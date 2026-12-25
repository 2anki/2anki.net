import express from 'express';
import { getDatabase } from '../../data_layer';
import { sendIndex } from './sendIndex';
import { consentRegionForRequest } from '../../lib/http/consentRegion';
import { hasSessionCookie } from '../../lib/http/sessionHint';
import { reissuedSessionCookieOptions } from '../../shared/session';
import type { ReissueSessionCookieUseCase } from '../../usecases/users/ReissueSessionCookieUseCase';
import {
  INDEX_HTML_CACHE_CONTROL,
  PRIVATE_INDEX_HTML_CACHE_CONTROL,
} from '../../lib/mountWebBuild';
import { getDefaultEmailService } from '../../services/EmailService/EmailService';
import {
  shouldSendContactAck,
  CONTACT_ACK_COOLDOWN_MS,
} from '../../lib/email/shouldSendContactAck';
import { normalizeEmail } from '../../lib/email/isValidEmailShape';
import {
  HONEYPOT_FIELD,
  isHoneypotTripped,
} from '../../lib/email/isHoneypotTripped';
import {
  InMemoryRateLimiter,
  type RateLimiter,
} from '../../lib/rateLimit/InMemoryRateLimiter';
import {
  hashIp,
  ipRateLimitBucket,
  resolveClientIp,
} from '../../lib/rateLimit/ipHelpers';

const HOUR_MS = 60 * 60 * 1000;
export const CONTACT_SUBMISSIONS_PER_IP_PER_HOUR = 10;

class IndexController {
  private readonly contactLimiter: RateLimiter;

  constructor(
    private readonly sessionCookie: ReissueSessionCookieUseCase,
    contactLimiter?: RateLimiter
  ) {
    this.contactLimiter =
      contactLimiter ??
      new InMemoryRateLimiter({
        windowMs: HOUR_MS,
        perKeyMax: CONTACT_SUBMISSIONS_PER_IP_PER_HOUR,
        globalMax: Number.POSITIVE_INFINITY,
      });
  }

  public async getIndex(request: express.Request, response: express.Response) {
    const reissued = await this.reissueSessionCookie(request, response);
    sendIndex(
      response,
      request.path,
      consentRegionForRequest(request),
      hasSessionCookie(request),
      reissued ? PRIVATE_INDEX_HTML_CACHE_CONTROL : INDEX_HTML_CACHE_CONTROL
    );
  }

  private async reissueSessionCookie(
    request: express.Request,
    response: express.Response
  ): Promise<boolean> {
    if (!hasSessionCookie(request)) {
      return false;
    }
    const token: string = request.cookies.token;
    const expires = await this.sessionCookie.execute(token);
    if (expires == null) {
      return false;
    }
    response.cookie('token', token, reissuedSessionCookieOptions(expires));
    return true;
  }

  async contactUs(req: express.Request, res: express.Response) {
    const { name, email, message } = req.body;
    // Never log the name, address or message body. This used to print all three
    // into the prod log, which is a CWE-532 leak of exactly the identifiers
    // .claude/rules/support-confidentiality.md exists to keep out of artifacts.
    // Shape only — enough to confirm the form arrived and see obvious abuse.
    console.info('Contact Us submission received', {
      hasName: typeof name === 'string' && name.trim().length > 0,
      messageLength: typeof message === 'string' ? message.length : 0,
    });
    // Silent 200 so the bot reads success and doesn't adapt. Nothing is
    // saved and no email fires — support never sees the probe.
    if (isHoneypotTripped(req.body[HONEYPOT_FIELD])) {
      console.info('Contact Us submission dropped by honeypot');
      return res.status(200).send();
    }
    const network = hashIp(ipRateLimitBucket(resolveClientIp(req)));
    if (!this.contactLimiter.check(network)) {
      console.info('Contact Us submission rate limited');
      res.set('Retry-After', '3600');
      return res.status(429).send({
        error: 'Too many messages from this network. Try again in an hour.',
      });
    }
    if (!email || !message) {
      return res.status(400).send({ error: 'Missing email or message' });
    }

    const attachments = Array.isArray(req.files) ? req.files : [];
    const database = getDatabase();

    const inserted = await database('feedback')
      .insert({
        name,
        email,
        message,
        attachments: JSON.stringify(attachments.map((a) => a.originalname)),
      })
      .returning('id');
    const feedbackId =
      typeof inserted?.[0] === 'object' ? inserted[0]?.id : inserted?.[0];

    const emailService = getDefaultEmailService();
    void emailService
      .sendContactEmail(name, email, message, attachments)
      .then((result) => {
        if (!result.didSend) {
          console.error(
            `Contact email notification failed for feedback row ${feedbackId}; the message is saved in the ops inbox`,
            result.error
          );
        }
      })
      .catch((err) => {
        console.error(
          `Contact email notification threw for feedback row ${feedbackId}; the message is saved in the ops inbox`,
          err
        );
      });

    // One normalized address drives the cooldown lookup AND the recipient —
    // if they could differ, padding or a "display <addr>" wrapper would mint a
    // fresh cooldown key while still delivering to the same mailbox.
    const normalizedEmail = normalizeEmail(email);
    const windowStart = new Date(Date.now() - CONTACT_ACK_COOLDOWN_MS);
    const recentRows = await database('feedback')
      .whereRaw('lower(btrim(email)) = ?', [normalizedEmail ?? ''])
      .where('created_at', '>', windowStart)
      .count<{ count: string | number }[]>('* as count');
    const recentCount = Number(recentRows?.[0]?.count ?? 0);

    if (shouldSendContactAck(normalizedEmail, message, recentCount)) {
      void emailService
        .sendContactConfirmationEmail(normalizedEmail as string)
        .catch((err) => {
          console.error(
            `Contact confirmation email failed for feedback row ${feedbackId}; submission unaffected`,
            err
          );
        });
    }

    return res.status(200).send();
  }
}

export default IndexController;

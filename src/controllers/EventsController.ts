import { Request, Response } from 'express';
import { classifyDevice } from '../lib/analytics/classifyDevice';
import { isPaying } from '../lib/isPaying';
import { trackingAllowedFor } from '../lib/http/consentRegion';
import { isAutomatedUserAgent } from '../lib/http/isAutomatedUserAgent';
import { KNOWN_EVENTS } from '../types/AnalyticsEvents';
import { TrackEventUseCase } from '../usecases/events/TrackEventUseCase';
import {
  parseFirstTouch,
  sanitizeLandingPath,
} from './helpers/parseFirstTouch';
import {
  signedInWallArmFor,
  signedInWallArmProps,
  type SignedInWallArm,
} from '../lib/upload/signedInWallArm';

const PROPS_MAX_BYTES = 1024;
const WALL_SPLIT_STAMPED_EVENT = 'monthly_partial_offer_shown';
const EVENT_NAME_MAX_LENGTH = 64;
const CLIENT_ORIGIN_TOKENS = new Set(['upload_card_ai']);

export function takesWallSplitArm(body: unknown): boolean {
  return (body as { name?: unknown } | null)?.name === WALL_SPLIT_STAMPED_EVENT;
}

function keptClientOrigin(value: unknown): string | null {
  if (typeof value === 'string' && CLIENT_ORIGIN_TOKENS.has(value)) {
    return value;
  }
  return sanitizeLandingPath(value);
}

export class EventsController {
  constructor(private readonly trackEventUseCase: TrackEventUseCase) {}

  track(req: Request, res: Response): void {
    const { name, props } = (req.body ?? {}) as {
      name: unknown;
      props?: unknown;
    };

    if (
      typeof name !== 'string' ||
      name.length === 0 ||
      name.length > EVENT_NAME_MAX_LENGTH
    ) {
      res.status(400).json({ error: 'Invalid event name' });
      return;
    }

    const safeProps = this.resolveProps(props);
    if (safeProps === null) {
      res.status(400).json({ error: 'Invalid props' });
      return;
    }

    const serialized = JSON.stringify(safeProps);
    if (serialized.length > PROPS_MAX_BYTES) {
      res.status(400).json({ error: 'Props too large' });
      return;
    }

    if (isAutomatedUserAgent(req.headers?.['user-agent'])) {
      res.status(202).end();
      return;
    }

    const userId = (res.locals.owner as number | undefined) ?? null;
    const anonymousId = trackingAllowedFor(req)
      ? ((req.cookies?.anon_id as string | undefined) ?? null)
      : null;

    const record = (wallSplitArm: SignedInWallArm) =>
      this.trackEventUseCase.execute({
        name,
        unknown: !KNOWN_EVENTS.has(
          name as Parameters<typeof KNOWN_EVENTS.has>[0]
        ),
        userId,
        anonymousId,
        props: {
          ...this.withDevice(name, this.withSignupOrigin(safeProps, req), req),
          ...signedInWallArmProps(wallSplitArm),
        },
      });

    const inWallSplit =
      name === WALL_SPLIT_STAMPED_EVENT &&
      userId != null &&
      !isPaying(res.locals);
    if (inWallSplit) {
      void this.recordWithWallSplitArm(userId, record);
    } else {
      record('off');
    }

    res.status(202).end();
  }

  // The browser reports the partial offer; the arm is the account's own, so it
  // is added here and the page never has to carry it. It names the account, not
  // the deck: either arm can see the offer for a deck outside the test (a Word
  // file uploaded on the page, a deck cut before the test, one claimed after
  // sign-up). Count exposures from signed_in_wall_split_exposed, never from here.
  private async recordWithWallSplitArm(
    userId: number,
    record: (arm: SignedInWallArm) => void
  ): Promise<void> {
    try {
      record(await signedInWallArmFor(userId));
    } catch (error) {
      console.error('[events] could not record the partial offer event', error);
    }
  }

  // upload_submitted is compared against the server's upload_started, which
  // records the device from the user agent, so it takes the device the same way.
  private withDevice(
    name: string,
    props: Record<string, unknown>,
    req: Request
  ): Record<string, unknown> {
    if (name !== 'upload_submitted') {
      return props;
    }
    return { ...props, device: classifyDevice(req.headers?.['user-agent']) };
  }

  private withSignupOrigin(
    props: Record<string, unknown>,
    req: Request
  ): Record<string, unknown> {
    const { signup_origin: sentOrigin, ...rest } = props;
    const keptOrigin = keptClientOrigin(sentOrigin);
    if (keptOrigin != null) {
      return { ...rest, signup_origin: keptOrigin };
    }
    const { signupOrigin } = parseFirstTouch(req.cookies?.first_touch);
    if (signupOrigin == null) {
      return rest;
    }
    return { ...rest, signup_origin: signupOrigin };
  }

  private resolveProps(raw: unknown): Record<string, unknown> | null {
    if (raw == null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) return null;
    // The wall split arm is added here from the account, never by the page.
    return Object.fromEntries(
      Object.entries(raw).filter(([key]) => key !== 'wall_split_arm')
    );
  }
}

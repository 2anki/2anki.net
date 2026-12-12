import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import type { Knex } from 'knex';

import ReEngagementRouter from './ReEngagementRouter';
import { emailHash } from '../lib/emailHash';
import { createUnsubscribeDatabase } from '../test/fakes/unsubscribeDatabase';

const HOLDER = { id: 7, email: 'holder@example.com', language: null };
const GERMAN = { id: 9, email: 'leser@example.com', language: 'de' };
const OTHER = { id: 8, email: 'other@example.com' };
const GUEST_EMAIL = 'guest@example.com';
const DONE_PAGE = 'https://2anki.net/unsubscribed';
const INVALID_PAGE = 'https://2anki.net/unsubscribed?link=invalid';

const CAMPAIGN_SENDS: Array<[string, string, Record<string, unknown>]> = [
  ['day-three re-engagement', 're_engagement_emails', {}],
  ['inactivity warning', 'inactivity_emails', {}],
  ['price lock-in', 'price_lock_in_emails', {}],
  ['pass ending', 'pass_winback_notifications', { campaign: 'pass_ending:3' }],
  [
    'semester renewal',
    'pass_winback_notifications',
    { campaign: 'pass_renewal:3' },
  ],
  [
    'AI gift reminder',
    'pass_winback_notifications',
    { campaign: 'ai_gift_reminder' },
  ],
];

describe('ReEngagementRouter unsubscribe', () => {
  let database: Knex;
  let server: http.Server;
  let url: string;

  beforeEach(async () => {
    vi.stubEnv('DOMAIN', 'https://2anki.net');
    database = await createUnsubscribeDatabase();
    await database('users').insert([HOLDER, OTHER, GERMAN]);
    const app = express();
    app.use(express.json());
    app.use(ReEngagementRouter(database));
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await database.destroy();
  });

  async function addressOptedOut(email: string): Promise<boolean> {
    const row = await database('email_opt_outs')
      .where('email_hash', emailHash(email))
      .first();
    return row != null;
  }

  async function accountOptedOut(userId: number): Promise<boolean> {
    const row = await database('email_preferences')
      .where({ user_id: userId, marketing_opt_out: true })
      .first();
    return row != null;
  }

  function openLink(token: string, init: RequestInit = {}) {
    return fetch(`${url}/unsubscribe?uid=${token}`, {
      redirect: 'manual',
      ...init,
    });
  }

  function oneClick(token: string) {
    return fetch(`${url}/unsubscribe?uid=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
  }

  describe.each(CAMPAIGN_SENDS)('a %s link', (_label, table, extra) => {
    beforeEach(async () => {
      await database(table).insert({
        user_id: HOLDER.id,
        token: 'tok',
        ...extra,
      });
    });

    it('opts the account and its address out and shows the done page', async () => {
      const res = await openLink('tok');

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(DONE_PAGE);
      expect(await accountOptedOut(HOLDER.id)).toBe(true);
      expect(await addressOptedOut(HOLDER.email)).toBe(true);
    });

    it('opts the recipient out on a one-click POST', async () => {
      const res = await oneClick('tok');

      expect(res.status).toBe(200);
      expect(await addressOptedOut(HOLDER.email)).toBe(true);
      expect(await accountOptedOut(HOLDER.id)).toBe(true);
    });
  });

  describe('an abandoned-checkout link', () => {
    it('opts out a guest with no account by address', async () => {
      await database('abandoned_checkout_recovery_emails').insert({
        session_id: 'cs_guest',
        user_email: GUEST_EMAIL,
        token: 'guest-tok',
      });

      const res = await openLink('guest-tok');

      expect(res.headers.get('location')).toBe(DONE_PAGE);
      expect(await addressOptedOut(GUEST_EMAIL)).toBe(true);
    });

    it('opts out an account holder by account and address', async () => {
      await database('abandoned_checkout_recovery_emails').insert({
        session_id: 'cs_holder',
        user_email: HOLDER.email,
        token: 'holder-tok',
      });

      await openLink('holder-tok');

      expect(await accountOptedOut(HOLDER.id)).toBe(true);
      expect(await addressOptedOut(HOLDER.email)).toBe(true);
    });

    it('opts out a guest on a one-click POST', async () => {
      await database('abandoned_checkout_recovery_emails').insert({
        session_id: 'cs_guest',
        user_email: GUEST_EMAIL,
        token: 'guest-tok',
      });

      const res = await oneClick('guest-tok');

      expect(res.status).toBe(200);
      expect(await addressOptedOut(GUEST_EMAIL)).toBe(true);
    });
  });

  it('shows the done page in the language of the recipient account', async () => {
    await database('re_engagement_emails').insert({
      user_id: GERMAN.id,
      token: 'de-tok',
    });

    const res = await openLink('de-tok');

    expect(res.headers.get('location')).toBe(`${DONE_PAGE}?lang=de`);
  });

  it('shows the done page again to a recipient who already unsubscribed', async () => {
    await database('inactivity_emails').insert({
      user_id: HOLDER.id,
      token: 'tok',
    });
    await openLink('tok');

    const res = await openLink('tok');

    expect(res.headers.get('location')).toBe(DONE_PAGE);
    expect(await addressOptedOut(HOLDER.email)).toBe(true);
  });

  it.each([
    ['an unknown token', '/unsubscribe?uid=ghost'],
    ['an empty token', '/unsubscribe?uid='],
    ['no token', '/unsubscribe'],
  ])('shows the invalid-link page for %s', async (_label, path) => {
    const res = await fetch(`${url}${path}`, { redirect: 'manual' });

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(INVALID_PAGE);
    expect(await database('email_opt_outs').count({ n: '*' })).toEqual([
      { n: 0 },
    ]);
  });

  it('shows the invalid-link page for a token whose account was deleted', async () => {
    await database('inactivity_emails').insert({ user_id: 99, token: 'tok' });

    const res = await openLink('tok');

    expect(res.headers.get('location')).toBe(INVALID_PAGE);
  });

  it('answers a one-click POST with an unknown token with 404', async () => {
    const res = await oneClick('ghost');

    expect(res.status).toBe(404);
  });

  it('unsubscribes the link recipient, not the signed-in visitor', async () => {
    await database('inactivity_emails').insert({
      user_id: HOLDER.id,
      token: 'tok',
    });

    await openLink('tok', { headers: { Cookie: 'token=session-of-user-8' } });

    expect(await addressOptedOut(HOLDER.email)).toBe(true);
    expect(await addressOptedOut(OTHER.email)).toBe(false);
    expect(await accountOptedOut(OTHER.id)).toBe(false);
  });
});

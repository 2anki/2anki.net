import crypto from 'node:crypto';
import Knex from 'knex';

import KnexConfig from '../../KnexConfig';
import hmacToken from '../../lib/misc/hmacToken';
import UsersRepository from '../UsersRepository';
import { AnkifySessionTokensRepository } from './AnkifySessionTokensRepository';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const LATER = new Date('2030-02-01T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';
const LOCK_WAIT_POLL_MS = 20;
const LOCK_WAIT_LIMIT_MS = 5000;

(RUN_INTEGRATION ? describe : describe.skip)(
  'AnkifySessionTokensRepository.insertForSession while a password reset runs (integration)',
  () => {
    const applicationName = `ankify-link-race-${process.pid}`;
    const db = Knex({
      ...KnexConfig,
      connection: {
        connectionString: process.env.DATABASE_URL,
        application_name: applicationName,
      },
    });
    const links = new AnkifySessionTokensRepository(db);
    const users = new UsersRepository(db);
    let userId: number;
    let clientId: number;
    let session: string;
    let resetToken: string;

    const unique = (label: string) => `${label}-${crypto.randomUUID()}`;

    const newLink = (tokenHash = unique('link').slice(0, 64)) => ({
      ankify_client_id: clientId,
      owner: userId,
      token_hash: tokenHash,
      expires_at: LATER,
    });

    async function waitForLockWaiters(count: number): Promise<void> {
      const deadline = Date.now() + LOCK_WAIT_LIMIT_MS;
      while (Date.now() < deadline) {
        const [row] = await db('pg_stat_activity')
          .where({ application_name: applicationName, wait_event_type: 'Lock' })
          .count<{ count: string }[]>('pid as count');
        if (Number(row.count) >= count) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_POLL_MS));
      }
      throw new Error(`fewer than ${count} sessions waited on a lock`);
    }

    async function liveLinkCount(): Promise<number> {
      const [row] = await db('ankify_session_tokens')
        .where({ owner: userId })
        .whereNull('revoked_at')
        .count<{ count: string }[]>('id as count');
      return Number(row.count);
    }

    beforeEach(async () => {
      vi.stubEnv('THE_HASHING_SECRET', 'ankify-link-race-hashing-secret');
      resetToken = unique('reset');
      const [user] = await db('users')
        .insert({
          name: 'ankify-link-race-test',
          email: `${unique('ankify-link-race')}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
          reset_token: hmacToken(resetToken),
          reset_token_expires_at: LATER,
        })
        .returning('id');
      userId = user.id;
      session = unique('session');
      await db('access_tokens').insert({ token: session, owner: userId });
      const [client] = await db('ankify_clients')
        .insert({
          owner: userId,
          container_id: unique('container'),
          anki_port: 20000,
          vnc_port: 0,
          novnc_port: 22000,
        })
        .returning('id');
      clientId = client.id;
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await db('access_tokens').where({ owner: userId }).del();
      await db('users').where({ id: userId }).del();
    });

    afterAll(() => db.destroy());

    it('a link minted while the reset holds the owner is refused once the session is gone', async () => {
      const holdsSessionRow = await db.transaction();
      await holdsSessionRow('access_tokens')
        .where({ token: session })
        .update({ created_at: holdsSessionRow.fn.now() });
      const resetting = users.resetPasswordEndingAccess('new-hash', resetToken);
      await waitForLockWaiters(1);
      const minting = links.insertForSession(newLink(), session);
      await waitForLockWaiters(2);
      await holdsSessionRow.rollback();

      const [reset, minted] = await Promise.all([resetting, minting]);

      expect(reset).toBe(1);
      expect(minted).toBeNull();
      expect(await liveLinkCount()).toBe(0);
    });

    it('a link minted before the reset takes the owner is revoked by it', async () => {
      const tokenHash = unique('held').slice(0, 64);
      const holdsLinkHash = await db.transaction();
      await holdsLinkHash('ankify_session_tokens').insert(newLink(tokenHash));
      const minting = links.insertForSession(newLink(tokenHash), session);
      await waitForLockWaiters(1);
      const resetting = users.resetPasswordEndingAccess('new-hash', resetToken);
      await waitForLockWaiters(2);
      await holdsLinkHash.rollback();

      const [minted, reset] = await Promise.all([minting, resetting]);

      expect(minted).toMatchObject({ owner: userId, token_hash: tokenHash });
      expect(reset).toBe(1);
      expect(await liveLinkCount()).toBe(0);
    });
  }
);

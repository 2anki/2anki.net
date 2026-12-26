import crypto from 'node:crypto';
import Knex from 'knex';

import KnexConfig from '../KnexConfig';
import { PasswordAttemptsRepository } from '../data_layer/PasswordAttemptsRepository';
import {
  ACCOUNT_WIDE_ATTEMPT_LIMIT,
  ACCOUNT_WIDE_WINDOW_MS,
  PasswordAttemptCap,
} from './PasswordAttemptCap';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const START = Date.parse('2026-12-25T09:00:00Z');

(RUN_INTEGRATION ? describe : describe.skip)(
  'PasswordAttemptCap against the migrated password_attempts table (integration)',
  () => {
    const db = Knex(KnexConfig);
    const repository = new PasswordAttemptsRepository(db);
    let clock: number;
    let subject: string;
    let cap: PasswordAttemptCap;

    async function claimTimes(count: number) {
      const claims = [];
      for (let attempt = 0; attempt < count; attempt += 1) {
        claims.push(await cap.claim(subject));
      }
      return claims;
    }

    beforeEach(() => {
      clock = START;
      subject = crypto.randomBytes(32).toString('hex');
      cap = new PasswordAttemptCap(repository, () => clock);
    });

    afterEach(async () => {
      await repository.deleteBySubject(subject);
    });

    afterAll(() => db.destroy());

    it('allows 20 attempts in the window and refuses the 21st', async () => {
      expect(await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT)).toEqual(
        Array(ACCOUNT_WIDE_ATTEMPT_LIMIT).fill({ allowed: true })
      );

      expect(await cap.claim(subject)).toEqual({
        allowed: false,
        retryAfterSeconds: ACCOUNT_WIDE_WINDOW_MS / 1000,
      });
      expect(await repository.countSince(subject, new Date(START - 1))).toBe(
        ACCOUNT_WIDE_ATTEMPT_LIMIT
      );
    });

    it('waits out the oldest attempt in the window when refusing', async () => {
      await cap.claim(subject);
      clock += 60_000;
      await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT - 1);

      expect(await cap.claim(subject)).toEqual({
        allowed: false,
        retryAfterSeconds: (ACCOUNT_WIDE_WINDOW_MS - 60_000) / 1000,
      });
    });

    it('reopens one attempt once the oldest leaves the window and prunes it', async () => {
      await cap.claim(subject);
      clock += 60_000;
      await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT - 1);
      clock = START + ACCOUNT_WIDE_WINDOW_MS + 1;

      expect(await cap.claim(subject)).toEqual({ allowed: true });
      expect(await repository.oldestSince(subject, new Date(0))).toEqual(
        new Date(START + 60_000)
      );
    });

    it('starts counting from zero after a clear', async () => {
      await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT);

      await cap.clear(subject);

      expect(await cap.claim(subject)).toEqual({ allowed: true });
      expect(await repository.countSince(subject, new Date(START - 1))).toBe(1);
    });
  }
);

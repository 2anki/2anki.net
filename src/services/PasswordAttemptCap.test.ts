import knex, { type Knex } from 'knex';

import { PasswordAttemptsRepository } from '../data_layer/PasswordAttemptsRepository';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';
import {
  ACCOUNT_WIDE_ATTEMPT_LIMIT,
  ACCOUNT_WIDE_WINDOW_MS,
  accountConfirmationSubject,
  loginAttemptSubject,
  PasswordAttemptCap,
} from './PasswordAttemptCap';

const START = Date.parse('2026-12-25T09:00:00Z');
const SUBJECT = 'a'.repeat(64);
const OTHER_SUBJECT = 'b'.repeat(64);

let db: Knex;
let clock: number;
let cap: PasswordAttemptCap;

beforeEach(async () => {
  vi.stubEnv('THE_HASHING_SECRET', 'password-attempt-cap-secret');
  db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await createPasswordAttemptsTable(db);
  clock = START;
  cap = new PasswordAttemptCap(new PasswordAttemptsRepository(db), () => clock);
});

afterEach(async () => {
  await db.destroy();
  vi.unstubAllEnvs();
});

async function claimTimes(count: number, subject = SUBJECT) {
  const claims = [];
  for (let attempt = 0; attempt < count; attempt += 1) {
    claims.push(await cap.claim(subject));
  }
  return claims;
}

describe('PasswordAttemptCap', () => {
  it('allows 20 attempts in the window and refuses the 21st', async () => {
    expect(await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT)).toEqual(
      Array(ACCOUNT_WIDE_ATTEMPT_LIMIT).fill({ allowed: true })
    );

    expect(await cap.claim(SUBJECT)).toEqual({
      allowed: false,
      retryAfterSeconds: ACCOUNT_WIDE_WINDOW_MS / 1000,
    });
  });

  it('reopens one attempt once the oldest leaves the window', async () => {
    await cap.claim(SUBJECT);
    clock += 60_000;
    await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT - 1);

    expect(await cap.claim(SUBJECT)).toEqual({
      allowed: false,
      retryAfterSeconds: (ACCOUNT_WIDE_WINDOW_MS - 60_000) / 1000,
    });
    clock = START + ACCOUNT_WIDE_WINDOW_MS;
    expect(await cap.claim(SUBJECT)).toEqual({ allowed: true });
    expect(await cap.claim(SUBJECT)).toMatchObject({ allowed: false });
  });

  it('keeps one account apart from another', async () => {
    await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT);

    expect(await cap.claim(OTHER_SUBJECT)).toEqual({ allowed: true });
  });

  it('clears an account so it starts again from zero', async () => {
    await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT);

    await cap.clear(SUBJECT);

    expect(await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT)).toEqual(
      Array(ACCOUNT_WIDE_ATTEMPT_LIMIT).fill({ allowed: true })
    );
  });

  it('keeps no row for a refused attempt', async () => {
    await claimTimes(ACCOUNT_WIDE_ATTEMPT_LIMIT + 5);

    expect(
      await db('password_attempts').where({ subject_hash: SUBJECT }).count({
        count: '*',
      })
    ).toEqual([{ count: ACCOUNT_WIDE_ATTEMPT_LIMIT }]);
  });

  it('prunes expired attempts of any account as new ones arrive', async () => {
    await claimTimes(3, OTHER_SUBJECT);
    clock += ACCOUNT_WIDE_WINDOW_MS;

    await cap.claim(SUBJECT);

    expect(await db('password_attempts').select('subject_hash')).toEqual([
      { subject_hash: SUBJECT },
    ]);
  });

  it('keys sign-in and email-change attempts apart, as 64-character hashes', () => {
    const login = loginAttemptSubject('learner@example.com');
    const confirm = accountConfirmationSubject(7);

    expect(login).toMatch(/^[0-9a-f]{64}$/);
    expect(confirm).toMatch(/^[0-9a-f]{64}$/);
    expect(login).not.toBe(confirm);
    expect(loginAttemptSubject('learner@example.com')).toBe(login);
  });
});

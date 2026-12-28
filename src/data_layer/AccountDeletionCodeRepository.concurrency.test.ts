import Knex from 'knex';
import KnexConfig from '../KnexConfig';
import { AccountDeletionCodeRepository } from './AccountDeletionCodeRepository';

const MINUTE_MS = 60 * 1000;
const SAMPLE_HASH = 'hashed-pw';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'AccountDeletionCodeRepository.issueCode under concurrency (integration)',
  () => {
    const db = Knex(KnexConfig);
    const createdUserIds: number[] = [];
    let sequence = 0;

    async function createUser(): Promise<number> {
      const [row] = await db('users')
        .insert({
          name: 'deletion-code-test',
          email: `deletion-code-test-${process.pid}-${Date.now()}-${sequence++}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      createdUserIds.push(row.id);
      return row.id;
    }

    function issue(
      repo: AccountDeletionCodeRepository,
      userId: number,
      codeHash: string,
      now = new Date()
    ) {
      return repo.issueCode({
        userId,
        codeHash,
        now,
        expiresAt: new Date(now.getTime() + 10 * MINUTE_MS),
        windowStart: new Date(now.getTime() - 15 * MINUTE_MS),
        maxPerWindow: 3,
      });
    }

    afterEach(async () => {
      await db('account_deletion_codes')
        .whereIn('user_id', createdUserIds)
        .del();
      await db('users').whereIn('id', createdUserIds).del();
      createdUserIds.length = 0;
    });

    afterAll(() => db.destroy());

    it('issues at most three of five concurrent codes for one account', async () => {
      const userId = await createUser();
      const repo = new AccountDeletionCodeRepository(db);

      const outcomes = await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
          issue(repo, userId, `hash-${index}`)
        )
      );

      expect([...outcomes].sort()).toEqual([
        'issued',
        'issued',
        'issued',
        'rate_limited',
        'rate_limited',
      ]);
      const rows = await db('account_deletion_codes').where({
        user_id: userId,
      });
      expect(rows).toHaveLength(3);
    });

    it('leaves one usable code after two concurrent issues', async () => {
      const userId = await createUser();
      const repo = new AccountDeletionCodeRepository(db);

      await Promise.all([
        issue(repo, userId, 'hash-first'),
        issue(repo, userId, 'hash-second'),
      ]);
      const later = new Date(Date.now() + 1000);
      const accepted = await Promise.all([
        repo.useLiveCode(userId, 'hash-first', later),
        repo.useLiveCode(userId, 'hash-second', later),
      ]);

      expect(accepted.filter(Boolean)).toHaveLength(1);
    });

    it('accepts only the newest code even when an older one is still unexpired', async () => {
      const userId = await createUser();
      const repo = new AccountDeletionCodeRepository(db);
      const now = new Date();
      await issue(repo, userId, 'hash-older', now);
      await issue(repo, userId, 'hash-newer', now);
      await db('account_deletion_codes')
        .where({ user_id: userId, code_hash: 'hash-older' })
        .update({ expires_at: new Date(now.getTime() + 10 * MINUTE_MS) });

      const later = new Date(now.getTime() + 1000);
      expect(await repo.useLiveCode(userId, 'hash-older', later)).toBe(false);
      expect(await repo.useLiveCode(userId, 'hash-newer', later)).toBe(true);
    });

    it('accepts the older code and refuses the newer one once the newer is voided', async () => {
      const userId = await createUser();
      const repo = new AccountDeletionCodeRepository(db);
      const now = new Date();
      await issue(repo, userId, 'hash-delivered', now);
      await issue(repo, userId, 'hash-undelivered', now);

      await repo.voidCode(userId, 'hash-undelivered');

      const later = new Date(now.getTime() + 1000);
      expect(await repo.useLiveCode(userId, 'hash-undelivered', later)).toBe(
        false
      );
      expect(await repo.useLiveCode(userId, 'hash-delivered', later)).toBe(
        true
      );
    });

    it('counts a voided code toward the three per window', async () => {
      const userId = await createUser();
      const repo = new AccountDeletionCodeRepository(db);
      const now = new Date();
      await issue(repo, userId, 'hash-0', now);
      await repo.voidCode(userId, 'hash-0');

      const outcomes = [];
      for (let index = 1; index <= 3; index += 1) {
        outcomes.push(await issue(repo, userId, `hash-${index}`, now));
      }

      expect(outcomes).toEqual(['issued', 'issued', 'rate_limited']);
    });
  }
);

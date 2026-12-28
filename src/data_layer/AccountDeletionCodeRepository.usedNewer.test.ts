import Knex from 'knex';
import KnexConfig from '../KnexConfig';
import { AccountDeletionCodeRepository } from './AccountDeletionCodeRepository';

const MINUTE_MS = 60 * 1000;
const SAMPLE_HASH = 'hashed-pw';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'AccountDeletionCodeRepository.useLiveCode after a newer code was used (integration)',
  () => {
    const db = Knex(KnexConfig);
    const createdUserIds: number[] = [];
    let sequence = 0;

    async function createUser(): Promise<number> {
      const [row] = await db('users')
        .insert({
          name: 'deletion-code-used-newer-test',
          email: `deletion-code-used-newer-${process.pid}-${Date.now()}-${sequence++}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      createdUserIds.push(row.id);
      return row.id;
    }

    afterEach(async () => {
      await db('account_deletion_codes')
        .whereIn('user_id', createdUserIds)
        .del();
      await db('users').whereIn('id', createdUserIds).del();
      createdUserIds.length = 0;
    });

    afterAll(() => db.destroy());

    it('refuses an older code once a newer one was used', async () => {
      const userId = await createUser();
      const repo = new AccountDeletionCodeRepository(db);
      const now = new Date();
      const issue = (codeHash: string) =>
        repo.issueCode({
          userId,
          codeHash,
          now,
          expiresAt: new Date(now.getTime() + 10 * MINUTE_MS),
          windowStart: new Date(now.getTime() - 15 * MINUTE_MS),
          maxPerWindow: 3,
        });
      await issue('hash-older');
      await issue('hash-newer');
      const later = new Date(now.getTime() + 1000);

      expect(await repo.useLiveCode(userId, 'hash-newer', later)).toBe(true);

      expect(await repo.useLiveCode(userId, 'hash-older', later)).toBe(false);
    });
  }
);

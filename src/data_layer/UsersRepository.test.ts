import { vi, type Mock } from 'vitest';
import Knex from 'knex';
import { randomUUID } from 'node:crypto';
import KnexConfig from '../KnexConfig';
import UsersRepository from './UsersRepository';
import type DeletedUserUsageRepository from './DeletedUserUsageRepository';
import {
  MINDMAP_STORAGE_CLEANUPS_TABLE,
  MindmapStorageCleanupRepository,
} from './MindmapStorageCleanupRepository';
import type { MindmapsId } from './public/Mindmaps';
import { isNewMonth } from '../lib/User/isNewMonth';
import { startOfMonthUtc } from '../lib/User/startOfMonthUtc';

function buildKnexMock() {
  const updateSpy = vi.fn().mockResolvedValue(1);
  const whereRawSpy = vi.fn().mockReturnValue({ update: updateSpy });
  const whereSpy = vi.fn().mockReturnValue({ update: updateSpy });
  const tableBuilder = { whereRaw: whereRawSpy, where: whereSpy };
  const knex = vi.fn().mockReturnValue(tableBuilder) as unknown as Mock & {
    whereRawSpy: Mock;
    whereSpy: Mock;
    updateSpy: Mock;
  };
  knex.whereRawSpy = whereRawSpy;
  knex.whereSpy = whereSpy;
  knex.updateSpy = updateSpy;
  return knex;
}

const SAMPLE_HASH = 'hashed-pw';

describe('UsersRepository.createUser', () => {
  it('persists signup_origin when provided', async () => {
    const insertSpy = vi.fn().mockReturnValue({
      returning: vi.fn().mockResolvedValue([{ id: 1 }]),
    });
    const tableBuilder = { insert: insertSpy };
    const knex = vi.fn().mockReturnValue(tableBuilder);
    const repo = new UsersRepository(knex as any);

    await repo.createUser(
      'al',
      SAMPLE_HASH,
      'al@example.com',
      '/notion-to-anki'
    );

    expect(insertSpy).toHaveBeenCalledWith({
      name: 'al',
      password: SAMPLE_HASH,
      email: 'al@example.com',
      signup_origin: '/notion-to-anki',
    });
  });

  it('defaults signup_origin to null when the caller omits it', async () => {
    const insertSpy = vi.fn().mockReturnValue({
      returning: vi.fn().mockResolvedValue([{ id: 1 }]),
    });
    const tableBuilder = { insert: insertSpy };
    const knex = vi.fn().mockReturnValue(tableBuilder);
    const repo = new UsersRepository(knex as any);

    await repo.createUser('al', SAMPLE_HASH, 'al@example.com');

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ signup_origin: null })
    );
  });
});

describe('UsersRepository.getByEmail', () => {
  it('uses LOWER(TRIM(email)) so mixed-case stored emails still match', async () => {
    const firstSpy = vi
      .fn()
      .mockResolvedValue({ id: 1, email: 'user@example.com' });
    const whereRawSpy = vi.fn().mockReturnValue({ first: firstSpy });
    const knex = vi
      .fn()
      .mockReturnValue({ whereRaw: whereRawSpy }) as unknown as Mock;
    const repo = new UsersRepository(knex as any);

    await repo.getByEmail('  User@Example.COM  ');

    expect(whereRawSpy).toHaveBeenCalledWith('LOWER(TRIM(email)) = LOWER(?)', [
      '  User@Example.COM  '.trim(),
    ]);
  });
});

describe('UsersRepository.getLanguageByEmail', () => {
  function buildLanguageKnex(row: { language: string | null } | undefined) {
    const firstSpy = vi.fn().mockResolvedValue(row);
    const selectSpy = vi.fn().mockReturnValue({ first: firstSpy });
    const whereRawSpy = vi.fn().mockReturnValue({ select: selectSpy });
    const knex = vi
      .fn()
      .mockReturnValue({ whereRaw: whereRawSpy }) as unknown as Mock;
    return { knex, whereRawSpy };
  }

  it('matches the email case-insensitively and returns the stored language', async () => {
    const { knex, whereRawSpy } = buildLanguageKnex({ language: 'de' });
    const repo = new UsersRepository(knex as any);

    const language = await repo.getLanguageByEmail('  User@Example.COM  ');

    expect(whereRawSpy).toHaveBeenCalledWith('LOWER(TRIM(email)) = LOWER(?)', [
      'User@Example.COM',
    ]);
    expect(language).toBe('de');
  });

  it('returns null when no user row matches', async () => {
    const { knex } = buildLanguageKnex(undefined);
    const repo = new UsersRepository(knex as any);

    const language = await repo.getLanguageByEmail('missing@example.com');

    expect(language).toBeNull();
  });

  it('returns null when the matched user has no language set', async () => {
    const { knex } = buildLanguageKnex({ language: null });
    const repo = new UsersRepository(knex as any);

    const language = await repo.getLanguageByEmail('user@example.com');

    expect(language).toBeNull();
  });
});

describe('UsersRepository.createUserAndSeedFromTombstone', () => {
  function buildTrxKnex(tombstoneSeed: any) {
    const insertReturning = vi.fn().mockResolvedValue([{ id: 99 }]);
    const updateSpy = vi.fn().mockResolvedValue(1);
    const whereForUpdate = { update: updateSpy };
    const trx: any = vi.fn().mockImplementation((table: string) => {
      if (table === 'users') {
        return {
          insert: vi.fn().mockReturnValue({ returning: insertReturning }),
          where: vi.fn().mockReturnValue(whereForUpdate),
        };
      }
      return {};
    });
    const transaction = vi.fn().mockImplementation(async (cb) => cb(trx));
    const knex: any = vi.fn();
    knex.transaction = transaction;
    const tombstoneRepo = {
      snapshot: vi.fn().mockResolvedValue(undefined),
      consumeIfCurrentMonth: vi.fn().mockResolvedValue(tombstoneSeed),
    };
    return { knex, tombstoneRepo, updateSpy, insertReturning };
  }

  it('inserts the user and skips the seed update when no tombstone exists', async () => {
    const { knex, tombstoneRepo, updateSpy } = buildTrxKnex(null);
    const repo = new UsersRepository(knex as any, tombstoneRepo as any);

    const result = await repo.createUserAndSeedFromTombstone(
      'al',
      SAMPLE_HASH,
      'al@example.com',
      '/notion-to-anki'
    );

    expect(result).toEqual([{ id: 99 }]);
    expect(tombstoneRepo.consumeIfCurrentMonth).toHaveBeenCalledTimes(1);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('seeds counters on the new user when a current-month tombstone is found', async () => {
    const seed = {
      cards_used_this_month: 80,
      cards_month_started_at: new Date('2026-05-01T00:00:00Z'),
      pdf_prints_this_month: 1,
      prints_month_started_at: new Date('2026-05-01T00:00:00Z'),
    };
    const { knex, tombstoneRepo, updateSpy } = buildTrxKnex(seed);
    const repo = new UsersRepository(knex as any, tombstoneRepo as any);

    await repo.createUserAndSeedFromTombstone(
      'al',
      SAMPLE_HASH,
      'al@example.com',
      null,
      null,
      new Date('2026-05-24T00:00:00Z')
    );

    expect(updateSpy).toHaveBeenCalledWith({
      cards_used_this_month: 80,
      cards_month_started_at: seed.cards_month_started_at,
      pdf_prints_this_month: 1,
      prints_month_started_at: seed.prints_month_started_at,
    });
  });

  it('falls back to now for null month-start values so the NOT NULL columns never receive null', async () => {
    const now = new Date('2026-05-24T00:00:00Z');
    const seed = {
      cards_used_this_month: 0,
      cards_month_started_at: null,
      pdf_prints_this_month: 0,
      prints_month_started_at: null,
    };
    const { knex, tombstoneRepo, updateSpy } = buildTrxKnex(seed);
    const repo = new UsersRepository(knex as any, tombstoneRepo as any);

    await repo.createUserAndSeedFromTombstone(
      'al',
      SAMPLE_HASH,
      'al@example.com',
      null,
      null,
      now
    );

    expect(updateSpy).toHaveBeenCalledWith({
      cards_used_this_month: 0,
      cards_month_started_at: now,
      pdf_prints_this_month: 0,
      prints_month_started_at: now,
    });
  });
});

describe('UsersRepository.changeEmailAndRelinkSubscriptions', () => {
  function buildTrxKnex() {
    const usersUpdate = vi.fn().mockResolvedValue(1);
    const subsUpdate = vi.fn().mockResolvedValue(1);
    const usersWhereRaw = vi.fn().mockReturnValue({
      update: usersUpdate.mockReturnValue({
        returning: vi.fn().mockResolvedValue([{ id: 1 }]),
      }),
    });
    const subsWhereRaw = vi.fn().mockReturnValue({ update: subsUpdate });
    const noticesWhereRaw = vi.fn().mockReturnValue({
      whereNotExists: vi.fn().mockReturnValue({
        del: vi.fn().mockResolvedValue(0),
      }),
    });
    const magicTokens = {
      whereIn: vi.fn().mockReturnValue({
        whereNull: vi.fn().mockReturnValue({
          update: vi.fn().mockResolvedValue(0),
        }),
      }),
    };
    const trx: any = vi.fn().mockImplementation((table: string) => {
      if (table === 'users') {
        return { whereRaw: usersWhereRaw };
      }
      if (table === 'subscriptions') {
        return {
          whereRaw: subsWhereRaw,
          select: vi.fn().mockReturnValue({ whereRaw: vi.fn() }),
        };
      }
      if (table === 'magic_tokens' || table === 'email_change_tokens') {
        return magicTokens;
      }
      if (table === 'pause_resume_warning_notices') {
        return { whereRaw: noticesWhereRaw };
      }
      return {};
    });
    trx.fn = { now: vi.fn().mockReturnValue('now()') };
    trx.raw = vi.fn();
    const transaction = vi.fn().mockImplementation(async (cb) => cb(trx));
    const knex: any = vi.fn();
    knex.transaction = transaction;
    return {
      knex,
      usersWhereRaw,
      usersUpdate,
      subsWhereRaw,
      subsUpdate,
      noticesWhereRaw,
    };
  }

  it('moves users.email and subscriptions.linked_email in one transaction', async () => {
    const {
      knex,
      usersWhereRaw,
      usersUpdate,
      subsWhereRaw,
      subsUpdate,
      noticesWhereRaw,
    } = buildTrxKnex();
    const repo = new UsersRepository(knex as any);

    await repo.changeEmailAndRelinkSubscriptions(
      ' Old@Example.com ',
      ' NEW@Example.com '
    );

    expect(usersWhereRaw).toHaveBeenCalledWith(
      'LOWER(TRIM(email)) = LOWER(?)',
      ['Old@Example.com']
    );
    expect(usersUpdate).toHaveBeenCalledWith({
      email: 'new@example.com',
      reset_token: null,
      reset_token_expires_at: null,
    });
    expect(subsWhereRaw).toHaveBeenCalledWith(
      'LOWER(linked_email) = ? OR (LOWER(email) = ? AND linked_email IS NULL)',
      ['old@example.com', 'old@example.com']
    );
    expect(subsUpdate).toHaveBeenCalledWith({
      linked_email: 'new@example.com',
    });
    expect(noticesWhereRaw).toHaveBeenCalledWith(
      'lower(subscription_email) = ?',
      ['old@example.com']
    );
  });
});

describe('UsersRepository.deleteUser', () => {
  it('snapshots usage to the tombstone before deleting the user', async () => {
    const userRow = {
      email: 'al@example.com',
      cards_used_this_month: 80,
      cards_month_started_at: new Date('2026-05-01T00:00:00Z'),
      pdf_prints_this_month: 1,
      prints_month_started_at: new Date('2026-05-01T00:00:00Z'),
    };
    const deleteOrder: string[] = [];
    const trx: any = vi.fn().mockImplementation((table: string) => {
      const del = vi.fn().mockImplementation(() => {
        deleteOrder.push(table);
        return Promise.resolve(1);
      });
      const chain: any = { del };
      chain.orWhere = vi.fn().mockReturnValue(chain);
      chain.orWhereRaw = vi.fn().mockReturnValue(chain);
      chain.whereRaw = vi.fn().mockReturnValue(chain);
      chain.select = vi.fn().mockReturnValue(chain);
      chain.whereIn = vi.fn().mockReturnValue(chain);
      if (table === 'users') {
        return {
          where: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              first: vi.fn().mockResolvedValue(userRow),
            }),
            del,
          }),
        };
      }
      return {
        where: vi.fn().mockReturnValue(chain),
        whereRaw: vi.fn().mockReturnValue(chain),
        whereIn: vi.fn().mockReturnValue(chain),
      };
    });
    trx.raw = vi.fn().mockResolvedValue({ rows: [] });
    const transaction = vi.fn().mockImplementation(async (cb) => cb(trx));
    const knex: any = vi.fn();
    knex.transaction = transaction;
    const tombstoneRepo = {
      snapshot: vi.fn().mockResolvedValue(undefined),
      consumeIfCurrentMonth: vi.fn(),
    };

    const repo = new UsersRepository(knex as any, tombstoneRepo as any);
    await repo.deleteUser('42');

    expect(tombstoneRepo.snapshot).toHaveBeenCalledTimes(1);
    const [, counters] = tombstoneRepo.snapshot.mock.calls[0];
    expect(counters).toEqual({
      cards_used_this_month: 80,
      cards_month_started_at: userRow.cards_month_started_at,
      pdf_prints_this_month: 1,
      prints_month_started_at: userRow.prints_month_started_at,
    });
    expect(deleteOrder[deleteOrder.length - 1]).toBe('users');
    for (const emailTable of [
      'feedback',
      'emoji_feedback',
      'abandoned_checkout_recovery_emails',
      'pause_resume_warning_notices',
      'subscriptions',
    ]) {
      expect(deleteOrder).toContain(emailTable);
    }
    expect(deleteOrder).toContain('cancellation_feedback');
  });

  it('skips the snapshot and email purge when the user row has no email', async () => {
    const touchedTables: string[] = [];
    const trx: any = vi.fn().mockImplementation((table: string) => {
      touchedTables.push(table);
      const chain: any = { del: vi.fn().mockResolvedValue(1) };
      chain.orWhereRaw = vi.fn().mockReturnValue(chain);
      return {
        where: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            first: vi.fn().mockResolvedValue({ email: null }),
          }),
          del: vi.fn().mockResolvedValue(1),
        }),
        whereRaw: vi.fn().mockReturnValue(chain),
      };
    });
    trx.raw = vi.fn().mockResolvedValue({ rows: [] });
    const transaction = vi.fn().mockImplementation(async (cb) => cb(trx));
    const knex: any = vi.fn();
    knex.transaction = transaction;
    const tombstoneRepo = {
      snapshot: vi.fn(),
      consumeIfCurrentMonth: vi.fn(),
    };

    const repo = new UsersRepository(knex as any, tombstoneRepo as any);
    await repo.deleteUser('42');

    expect(tombstoneRepo.snapshot).not.toHaveBeenCalled();
    expect(touchedTables).not.toContain('feedback');
    expect(touchedTables).not.toContain('subscriptions');
  });

  it('purges emoji_feedback rows by owner id', async () => {
    const emojiWhereArgs: unknown[] = [];
    const trx: any = vi.fn().mockImplementation((table: string) => {
      if (table === 'users') {
        return {
          where: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              first: vi.fn().mockResolvedValue({ email: null }),
            }),
            del: vi.fn().mockResolvedValue(1),
          }),
        };
      }
      const chain: any = { del: vi.fn().mockResolvedValue(1) };
      chain.orWhereRaw = vi.fn().mockReturnValue(chain);
      chain.whereRaw = vi.fn().mockReturnValue(chain);
      chain.whereIn = vi.fn().mockReturnValue(chain);
      return {
        where: vi.fn().mockImplementation((arg: unknown) => {
          if (table === 'emoji_feedback') emojiWhereArgs.push(arg);
          return chain;
        }),
        whereRaw: vi.fn().mockReturnValue(chain),
        whereIn: vi.fn().mockReturnValue(chain),
      };
    });
    trx.raw = vi.fn().mockResolvedValue({ rows: [] });
    const transaction = vi.fn().mockImplementation(async (cb) => cb(trx));
    const knex: any = vi.fn();
    knex.transaction = transaction;
    const tombstoneRepo = {
      snapshot: vi.fn(),
      consumeIfCurrentMonth: vi.fn(),
    };

    const repo = new UsersRepository(knex as any, tombstoneRepo as any);
    await repo.deleteUser('42');

    expect(emojiWhereArgs).toContainEqual({ owner: '42' });
  });
});

describe('UsersRepository.countTotalUsers', () => {
  it('counts every row in the users table and coerces the string count to a number', async () => {
    const firstSpy = vi.fn().mockResolvedValue({ count: '19389' });
    const countSpy = vi.fn().mockReturnValue({ first: firstSpy });
    const knex = vi
      .fn()
      .mockReturnValue({ count: countSpy }) as unknown as Mock;
    const repo = new UsersRepository(knex as any);

    const total = await repo.countTotalUsers();

    expect(countSpy).toHaveBeenCalledWith('* as count');
    expect(total).toBe(19389);
  });

  it('returns 0 when the count row is missing', async () => {
    const firstSpy = vi.fn().mockResolvedValue(undefined);
    const countSpy = vi.fn().mockReturnValue({ first: firstSpy });
    const knex = vi
      .fn()
      .mockReturnValue({ count: countSpy }) as unknown as Mock;
    const repo = new UsersRepository(knex as any);

    const total = await repo.countTotalUsers();

    expect(total).toBe(0);
  });
});

describe('UsersRepository.countSignupsSince', () => {
  it('binds the cutoff date against created_at and coerces the count', async () => {
    const firstSpy = vi.fn().mockResolvedValue({ count: '42' });
    const countSpy = vi.fn().mockReturnValue({ first: firstSpy });
    const whereSpy = vi.fn().mockReturnValue({ count: countSpy });
    const knex = vi
      .fn()
      .mockReturnValue({ where: whereSpy }) as unknown as Mock;
    const repo = new UsersRepository(knex as any);

    const since = new Date('2026-05-30T14:32:07.000Z');
    const count = await repo.countSignupsSince(since);

    expect(whereSpy).toHaveBeenCalledWith('created_at', '>=', since);
    expect(countSpy).toHaveBeenCalledWith('* as count');
    expect(count).toBe(42);
  });
});

describe('UsersRepository.incrementPrintUsage', () => {
  const pg = Knex({ client: 'pg' });

  afterAll(() => pg.destroy());

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stamps the month boundary in UTC so getPrintUsage counts the print in the same month', () => {
    vi.setSystemTime(new Date('2026-07-15T12:00:00.000Z'));
    const repo = new UsersRepository(pg as any);

    const { bindings } = repo.incrementPrintUsage(1).toSQL();
    const stampedBoundary = bindings.find(
      (binding): binding is Date => binding instanceof Date
    );

    expect(stampedBoundary).toBeInstanceOf(Date);
    expect((stampedBoundary as Date).toISOString()).toBe(
      startOfMonthUtc(new Date()).toISOString()
    );
    expect(isNewMonth(stampedBoundary as Date, new Date())).toBe(false);
  });
});

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'UsersRepository.deleteUser — FK cascade (integration)',
  () => {
    const db = Knex(KnexConfig);
    let userId: number;

    beforeEach(async () => {
      const rows = await db('users')
        .insert({
          name: 'cascade-test',
          email: `cascade-test-${Date.now()}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      userId = rows[0].id;

      await db('inactivity_emails').insert({
        user_id: userId,
        token: `inactivity-tok-${userId}`,
      });

      await db('re_engagement_emails').insert({
        user_id: userId,
        token: `reengagement-tok-${userId}`,
      });

      await db('email_preferences').insert({
        user_id: userId,
        marketing_opt_out: false,
      });

      await db('favorites').insert({
        owner: userId,
        object_id: `fav-obj-${userId}`,
        type: 'page',
      });
    });

    afterEach(async () => {
      await db('inactivity_emails').where({ user_id: userId }).del();
      await db('re_engagement_emails').where({ user_id: userId }).del();
      await db('email_preferences').where({ user_id: userId }).del();
      await db('favorites').where({ owner: userId }).del();
      await db('users').where({ id: userId }).del();
    });

    afterAll(() => db.destroy());

    it('removes the user and cascades to inactivity_emails and re_engagement_emails', async () => {
      const repo = new UsersRepository(db);

      await repo.deleteUser(String(userId));

      const user = await db('users').where({ id: userId }).first();
      const inactivity = await db('inactivity_emails')
        .where({ user_id: userId })
        .first();
      const reEngagement = await db('re_engagement_emails')
        .where({ user_id: userId })
        .first();

      expect(user).toBeUndefined();
      expect(inactivity).toBeUndefined();
      expect(reEngagement).toBeUndefined();
    });

    it('deletes a user that has an email_preferences row without an FK violation', async () => {
      const repo = new UsersRepository(db);

      await repo.deleteUser(String(userId));

      const user = await db('users').where({ id: userId }).first();
      const preferences = await db('email_preferences')
        .where({ user_id: userId })
        .first();

      expect(user).toBeUndefined();
      expect(preferences).toBeUndefined();
    });

    it('cascades to favorites when the user is deleted', async () => {
      const repo = new UsersRepository(db);

      await repo.deleteUser(String(userId));

      const favorite = await db('favorites').where({ owner: userId }).first();

      expect(favorite).toBeUndefined();
    });

    it('cascades the previously-leaking owner tables', async () => {
      const repo = new UsersRepository(db);
      await db('notion_top_level_pages').insert({
        owner: userId,
        notion_page_id: `page-${userId}`,
        title: 'A cached workspace page title',
        parent_type: 'workspace',
      });
      await db('parser_rules').insert({
        object_id: `obj-${userId}`,
        owner: userId,
      });
      await db('api_key_usage').insert({
        user_id: userId,
        month: '2026-08-01',
      });

      await repo.deleteUser(String(userId));

      expect(
        await db('notion_top_level_pages').where({ owner: userId }).first()
      ).toBeUndefined();
      expect(
        await db('parser_rules').where({ owner: userId }).first()
      ).toBeUndefined();
      expect(
        await db('api_key_usage').where({ user_id: userId }).first()
      ).toBeUndefined();
    });

    it('keeps the mind map storage cleanups queued for the user', async () => {
      const repo = new UsersRepository(db);
      const mindmapId = randomUUID();
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: mindmapId,
        user_id: userId,
      });

      try {
        await repo.deleteUser(String(userId));

        expect(
          await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
            .where({ user_id: userId })
            .pluck('mindmap_id')
        ).toEqual([mindmapId]);
      } finally {
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ user_id: userId })
          .del();
      }
    });

    it("lets the queue finish a deleted user's cleanup without a users row", async () => {
      const repo = new UsersRepository(db);
      const queue = new MindmapStorageCleanupRepository(db);
      const mindmapId = randomUUID() as MindmapsId;
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: mindmapId,
        user_id: userId,
      });

      try {
        await repo.deleteUser(String(userId));
        const pending = await queue.listPending({
          limit: 10_000,
          maxAttempts: 10,
          removedBefore: new Date(),
          imagesPerAccount: 10_000,
        });
        await queue.complete(mindmapId);

        expect(
          pending.filter((entry) => entry.mindmapId === mindmapId)
        ).toEqual([{ mindmapId, userId, objectKey: null }]);
        expect(
          await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({
            mindmap_id: mindmapId,
          })
        ).toEqual([]);
      } finally {
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ user_id: userId })
          .del();
      }
    });

    it('queues the images of every mind map the account still owns', async () => {
      const repo = new UsersRepository(db);
      const owned = await db('mindmaps')
        .insert([
          { user_id: userId, title: 'First' },
          { user_id: userId, title: 'Second' },
        ])
        .returning('id');

      try {
        await repo.deleteUser(String(userId));

        expect(await db('mindmaps').where({ user_id: userId })).toEqual([]);
        expect(
          await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
            .where({ user_id: userId })
            .orderBy('mindmap_id')
            .select('mindmap_id', 'object_key')
        ).toEqual(
          owned
            .map((row: { id: string }) => row.id)
            .sort()
            .map((id: string) => ({ mindmap_id: id, object_key: null }))
        );
      } finally {
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ user_id: userId })
          .del();
      }
    });

    it('keeps the queued rows and queues the map when a removed image is pending', async () => {
      const repo = new UsersRepository(db);
      const [map] = await db('mindmaps')
        .insert({ user_id: userId, title: 'Edited' })
        .returning('id');
      const objectKey = `mindmaps/${userId}/${map.id}/removed.png`;
      const deletedMapId = randomUUID();
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert([
        { mindmap_id: map.id, user_id: userId, object_key: objectKey },
        { mindmap_id: deletedMapId, user_id: userId },
      ]);

      try {
        await repo.deleteUser(String(userId));

        expect(
          await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
            .where({ user_id: userId })
            .orderBy('id')
            .select('mindmap_id', 'object_key')
        ).toEqual([
          { mindmap_id: map.id, object_key: objectKey },
          { mindmap_id: deletedMapId, object_key: null },
          { mindmap_id: map.id, object_key: null },
        ]);
      } finally {
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ user_id: userId })
          .del();
      }
    });

    it("does not queue another account's mind maps", async () => {
      const repo = new UsersRepository(db);
      const [other] = await db('users')
        .insert({
          name: 'mindmap-bystander',
          email: `mindmap-bystander-${Date.now()}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      const [theirs] = await db('mindmaps')
        .insert({ user_id: other.id, title: 'Theirs' })
        .returning('id');

      try {
        await repo.deleteUser(String(userId));

        expect(
          await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({
            mindmap_id: theirs.id,
          })
        ).toEqual([]);
        expect(await db('mindmaps').where({ id: theirs.id })).toHaveLength(1);
      } finally {
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ user_id: userId })
          .del();
        await db('users').where({ id: other.id }).del();
      }
    });

    it('purges email-keyed feedback and subscription rows', async () => {
      const repo = new UsersRepository(db);
      const user = await db('users').where({ id: userId }).first();
      await db('feedback').insert({
        name: 'cascade-test',
        email: user.email.toUpperCase(),
        message: 'a message with personal detail',
      });
      await db('subscriptions').insert({
        email: user.email,
        active: false,
        payload: JSON.stringify({}),
      });

      try {
        await repo.deleteUser(String(userId));

        expect(
          await db('feedback')
            .whereRaw('lower(email) = ?', [user.email.toLowerCase()])
            .first()
        ).toBeUndefined();
        expect(
          await db('subscriptions')
            .whereRaw('lower(email) = ?', [user.email.toLowerCase()])
            .first()
        ).toBeUndefined();
      } finally {
        await db('feedback')
          .whereRaw('lower(email) = ?', [user.email.toLowerCase()])
          .del();
        await db('subscriptions')
          .whereRaw('lower(email) = ?', [user.email.toLowerCase()])
          .del();
      }
    });

    // subscriptions.email is the Stripe payer, linked_email the account the
    // entitlement was granted to. Purging on the payer address alone would
    // revoke a live third party's paid access.
    it('leaves a payer-matched subscription that is linked to another account', async () => {
      const repo = new UsersRepository(db);
      const user = await db('users').where({ id: userId }).first();
      const linkedEmail = `beneficiary-${userId}@example.com`;
      await db('subscriptions').insert({
        email: user.email,
        linked_email: linkedEmail,
        active: true,
        payload: JSON.stringify({}),
      });

      try {
        await repo.deleteUser(String(userId));

        const survivor = await db('subscriptions')
          .where({ linked_email: linkedEmail })
          .first();
        expect(survivor).toBeDefined();
        expect(survivor.active).toBe(true);
      } finally {
        await db('subscriptions').where({ linked_email: linkedEmail }).del();
      }
    });

    it('purges a subscription linked to the deleted user even when another address paid', async () => {
      const repo = new UsersRepository(db);
      const user = await db('users').where({ id: userId }).first();
      const payerEmail = `payer-${userId}@example.com`;
      await db('subscriptions').insert({
        email: payerEmail,
        linked_email: user.email,
        active: true,
        payload: JSON.stringify({}),
      });

      try {
        await repo.deleteUser(String(userId));

        expect(
          await db('subscriptions').where({ email: payerEmail }).first()
        ).toBeUndefined();
      } finally {
        await db('subscriptions').where({ email: payerEmail }).del();
      }
    });

    // A claim token is written before the claim is confirmed, so merely being
    // issued a claim link made the account permanently undeletable.
    it('deletes a user who has claimed an anonymous pass, releasing the pass', async () => {
      const repo = new UsersRepository(db);
      const passRows = await db('anonymous_passes')
        .insert({
          stripe_session_id: `cs_claim_${userId}`,
          kind: '7d',
          expires_at: new Date(Date.now() + 86_400_000),
          payment_intent_id: `pi_claim_${userId}`,
          claimed_by_user_id: userId,
        })
        .returning('id');
      const passId = passRows[0].id;
      await db('pass_claim_tokens').insert({
        user_id: userId,
        anonymous_pass_id: passId,
        token_hash: `claim-tok-${userId}`,
        expires_at: new Date(Date.now() + 3_600_000),
      });

      try {
        await repo.deleteUser(String(userId));

        expect(await db('users').where({ id: userId }).first()).toBeUndefined();
        expect(
          await db('pass_claim_tokens').where({ user_id: userId }).first()
        ).toBeUndefined();

        // The pass outlives the user — it was paid for and may be re-claimed.
        const pass = await db('anonymous_passes').where({ id: passId }).first();
        expect(pass).toBeDefined();
        expect(pass.claimed_by_user_id).toBeNull();
      } finally {
        await db('pass_claim_tokens').where({ user_id: userId }).del();
        await db('anonymous_passes').where({ id: passId }).del();
      }
    });
  }
);

describe('UsersRepository.claimStripeCustomerId', () => {
  let db: ReturnType<typeof Knex>;

  beforeEach(async () => {
    db = Knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.string('stripe_customer_id');
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('stores and returns the candidate when the row has no customer yet', async () => {
    const [id] = await db('users').insert({ stripe_customer_id: null });
    const repo = new UsersRepository(db);

    const result = await repo.claimStripeCustomerId(id, 'cus_fresh');

    expect(result).toBe('cus_fresh');
    const row = await db('users').where({ id }).first();
    expect(row.stripe_customer_id).toBe('cus_fresh');
  });

  it('keeps the existing id and returns it rather than overwriting', async () => {
    const [id] = await db('users').insert({ stripe_customer_id: 'cus_winner' });
    const repo = new UsersRepository(db);

    const result = await repo.claimStripeCustomerId(id, 'cus_loser');

    expect(result).toBe('cus_winner');
    const row = await db('users').where({ id }).first();
    expect(row.stripe_customer_id).toBe('cus_winner');
  });
});

describe('UsersRepository.clearStripeCustomerIdIf', () => {
  let db: ReturnType<typeof Knex>;

  beforeEach(async () => {
    db = Knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.string('stripe_customer_id');
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('clears the id when it still equals the stale value', async () => {
    const [id] = await db('users').insert({ stripe_customer_id: 'cus_stale' });
    const repo = new UsersRepository(db);

    await repo.clearStripeCustomerIdIf(id, 'cus_stale');

    const row = await db('users').where({ id }).first();
    expect(row.stripe_customer_id).toBeNull();
  });

  it('leaves a changed id untouched', async () => {
    const [id] = await db('users').insert({ stripe_customer_id: 'cus_newer' });
    const repo = new UsersRepository(db);

    await repo.clearStripeCustomerIdIf(id, 'cus_stale');

    const row = await db('users').where({ id }).first();
    expect(row.stripe_customer_id).toBe('cus_newer');
  });
});

describe('UsersRepository.createUserAndSeedFromTombstone attribution column', () => {
  function buildInsertKnex() {
    const insertSpy = vi
      .fn()
      .mockReturnValue({ returning: vi.fn().mockResolvedValue([{ id: 5 }]) });
    const trx = vi.fn().mockReturnValue({ insert: insertSpy });
    const knex = Object.assign(vi.fn(), {
      transaction: vi
        .fn()
        .mockImplementation(async (cb: (t: typeof trx) => unknown) => cb(trx)),
    }) as unknown as Knex.Knex;
    const tombstoneRepo = {
      snapshot: vi.fn(),
      consumeIfCurrentMonth: vi.fn().mockResolvedValue(null),
    } as unknown as DeletedUserUsageRepository;
    return { knex, tombstoneRepo, insertSpy };
  }

  it('stores the ad click attribution as jsonb', async () => {
    const { knex, tombstoneRepo, insertSpy } = buildInsertKnex();
    const repo = new UsersRepository(knex, tombstoneRepo);

    await repo.createUserAndSeedFromTombstone(
      'al',
      SAMPLE_HASH,
      'al@example.com',
      '/notion-to-anki',
      { gclid: 'Cj0abc', utm_source: 'google', utm_campaign: 'notion' }
    );

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        signup_origin: '/notion-to-anki',
        signup_attribution: JSON.stringify({
          gclid: 'Cj0abc',
          utm_source: 'google',
          utm_campaign: 'notion',
        }),
      })
    );
  });

  it('stores null attribution when the signup carried no ad click', async () => {
    const { knex, tombstoneRepo, insertSpy } = buildInsertKnex();
    const repo = new UsersRepository(knex, tombstoneRepo);

    await repo.createUserAndSeedFromTombstone(
      'al',
      SAMPLE_HASH,
      'al@example.com'
    );

    expect(insertSpy).toHaveBeenCalledWith(
      expect.objectContaining({ signup_attribution: null })
    );
  });
});

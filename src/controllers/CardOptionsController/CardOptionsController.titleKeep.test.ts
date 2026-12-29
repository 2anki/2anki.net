import { vi } from 'vitest';
import knexLib, { Knex } from 'knex';
import type { Request, Response } from 'express';
import CardOptionsController from './CardOptionsController';
import SettingsService from '../../services/SettingsService';
import SettingsRepository from '../../data_layer/SettingsRepository';

function makeRes(owner: string) {
  const send = vi.fn();
  const status = vi.fn().mockReturnValue({ send });
  return { res: { locals: { owner }, status } as unknown as Response, status };
}

function makeReq(settings: Record<string, unknown>) {
  return {
    params: { id: settings.object_id },
    body: { settings },
  } as unknown as Request;
}

describe('POST /settings/create keeps the stored page title', () => {
  let db: Knex;
  let controller: CardOptionsController;

  beforeEach(async () => {
    db = knexLib({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('settings', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.json('payload').notNullable();
      t.timestamp('updated_at').defaultTo(db.fn.now());
      t.unique(['owner', 'object_id']);
    });
    controller = new CardOptionsController(
      new SettingsService(new SettingsRepository(db))
    );
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('keeps the title when a save from a new tab sends none', async () => {
    await controller.createSetting(
      makeReq({
        object_id: 'page-a',
        title: 'Organic Chemistry',
        payload: { deckName: 'Old' },
      }),
      makeRes('42').res
    );

    const { res, status } = makeRes('42');
    await controller.createSetting(
      makeReq({ object_id: 'page-a', payload: { deckName: 'New' } }),
      res
    );

    expect(status).toHaveBeenCalledWith(200);
    const row = await db('settings')
      .where({ owner: '42', object_id: 'page-a' })
      .first();
    expect(row.title).toBe('Organic Chemistry');
    expect(JSON.parse(row.payload)).toEqual({ deckName: 'New' });
  });

  it('keeps the title when a save sends an empty one', async () => {
    await controller.createSetting(
      makeReq({
        object_id: 'page-a',
        title: 'Organic Chemistry',
        payload: { deckName: 'Old' },
      }),
      makeRes('42').res
    );

    await controller.createSetting(
      makeReq({ object_id: 'page-a', title: '', payload: { deckName: 'New' } }),
      makeRes('42').res
    );

    const row = await db('settings')
      .where({ owner: '42', object_id: 'page-a' })
      .first();
    expect(row.title).toBe('Organic Chemistry');
  });

  it("leaves another user's row for the same page untouched", async () => {
    await controller.createSetting(
      makeReq({
        object_id: 'page-a',
        title: 'Organic Chemistry',
        payload: { deckName: 'Mine' },
      }),
      makeRes('42').res
    );

    await controller.createSetting(
      makeReq({
        object_id: 'page-a',
        title: 'Other',
        payload: { deckName: 'Theirs' },
      }),
      makeRes('99').res
    );

    const mine = await db('settings')
      .where({ owner: '42', object_id: 'page-a' })
      .first();
    expect(mine.title).toBe('Organic Chemistry');
    expect(JSON.parse(mine.payload)).toEqual({ deckName: 'Mine' });
  });
});

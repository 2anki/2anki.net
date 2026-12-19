import type { Knex } from 'knex';
import { CompleteJobUseCase } from './CompleteJobUseCase';
import { createJobCompletionStore } from '../../data_layer/createJobCompletionStore';
import {
  OWNER,
  cardsUsed,
  createJobCompletionDatabase,
  insertJob,
  jobStatus,
} from '../../test/fakes/jobCompletionDatabase';

describe('CompleteJobUseCase', () => {
  let database: Knex;
  let useCase: CompleteJobUseCase;

  beforeEach(async () => {
    database = await createJobCompletionDatabase();
    useCase = new CompleteJobUseCase(createJobCompletionStore(database));
    await insertJob(database, 'page-1', 'step3_building_deck');
  });

  afterEach(async () => {
    await database.destroy();
  });

  async function storedJob() {
    return database('jobs')
      .where({ object_id: 'page-1', owner: OWNER })
      .first();
  }

  async function storedReason(): Promise<unknown> {
    const row = await storedJob();
    return JSON.parse(row.job_reason_failure);
  }

  it('marks the job as done with its card count and reports it completed', async () => {
    const outcome = await useCase.execute('page-1', OWNER, 42);

    expect(outcome).toBe('completed');
    expect(await storedJob()).toMatchObject({
      status: 'done',
      card_count: 42,
      job_reason_failure: null,
    });
  });

  it('counts the delivered cards against the monthly allowance', async () => {
    await useCase.execute('page-1', OWNER, 42);

    expect(await cardsUsed(database)).toBe(42);
  });

  it('does not count anything for a deck with no cards', async () => {
    await useCase.execute('page-1', OWNER, 0);

    expect(await cardsUsed(database)).toBe(0);
  });

  it('counts the cards of a job completed twice only once', async () => {
    const first = await useCase.execute('page-1', OWNER, 30);
    const second = await useCase.execute('page-1', OWNER, 30);

    expect(first).toBe('completed');
    expect(second).toBe('already_done');
    expect(await cardsUsed(database)).toBe(30);
  });

  it('leaves a cancelled job cancelled and counts nothing', async () => {
    await database('jobs')
      .where({ object_id: 'page-1' })
      .update({ status: 'cancelled' });

    const outcome = await useCase.execute('page-1', OWNER, 50);

    expect(outcome).toBe('cancelled');
    expect(await jobStatus(database, 'page-1')).toBe('cancelled');
    expect(await cardsUsed(database)).toBe(0);
  });

  it('reports a job deleted from My decks as deleted and counts nothing', async () => {
    await database('jobs').where({ object_id: 'page-1' }).delete();

    const outcome = await useCase.execute('page-1', OWNER, 50);

    expect(outcome).toBe('deleted');
    expect(await cardsUsed(database)).toBe(0);
  });

  it('stores the conversion report with the done write', async () => {
    const report = {
      summary: { blocks_seen: 52, cards_created: 34, blocks_skipped: 3 },
      entries: [],
    };

    await useCase.execute(
      'page-1',
      OWNER,
      34,
      undefined,
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      0,
      report
    );

    const row = await storedJob();
    expect(JSON.parse(row.conversion_report)).toEqual(report);
  });

  it('stores a dropped-assets signal when images were dropped', async () => {
    await useCase.execute('page-1', OWNER, 12, undefined, 3);

    expect(await storedReason()).toEqual({
      code: 'notion_assets_dropped',
      dropped_assets: 3,
    });
  });

  it('stores how many dropped assets were over a download limit', async () => {
    await useCase.execute(
      'page-1',
      OWNER,
      12,
      undefined,
      3,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      0,
      undefined,
      2
    );

    expect(await storedReason()).toEqual({
      code: 'notion_assets_dropped',
      dropped_assets: 3,
      oversized_assets: 2,
    });
  });

  it('stores a guessed-columns signal when the mapping was inferred', async () => {
    await useCase.execute('page-1', OWNER, 12, undefined, 0, {
      frontField: 'Notes',
      backField: 'Tags',
    });

    expect(await storedReason()).toEqual({
      code: 'notion_columns_guessed',
      front_field: 'Notes',
      back_field: 'Tags',
    });
  });

  it('stores a namespaced truncation signal', async () => {
    await useCase.execute('page-1', OWNER, 42, {
      blocksConverted: 100,
      subDeckRulesSkipped: true,
    });

    expect(await storedReason()).toEqual({
      code: 'notion_truncated',
      blocks_converted: 100,
      sub_deck_rules_skipped: true,
    });
  });

  it('stores a monthly_limit_partial signal that takes precedence over the notion signal', async () => {
    await useCase.execute(
      'page-1',
      OWNER,
      100,
      { blocksConverted: 40, subDeckRulesSkipped: true },
      0,
      undefined,
      {
        cardsDelivered: 100,
        cardsHeldBack: 25,
        limit: 100,
        resetOn: '2026-08-01T00:00:00.000Z',
      }
    );

    expect(await storedReason()).toEqual({
      code: 'monthly_limit_partial',
      cards_delivered: 100,
      cards_held_back: 25,
      limit: 100,
      reset_on: '2026-08-01T00:00:00.000Z',
    });
  });

  it('names the per-deck cap in the partial signal of a throwaway-email deck', async () => {
    await useCase.execute('page-1', OWNER, 21, undefined, 0, undefined, {
      cardsDelivered: 21,
      cardsHeldBack: 9,
      limit: 100,
      resetOn: '2026-08-01T00:00:00.000Z',
      deckCap: 21,
    });

    expect(await storedReason()).toMatchObject({
      code: 'monthly_limit_partial',
      cards_delivered: 21,
      cards_held_back: 9,
      deck_cap: 21,
    });
  });

  it('stores a resolved-database-path signal when no other signal fires', async () => {
    await useCase.execute(
      'page-1',
      OWNER,
      12,
      undefined,
      0,
      undefined,
      undefined,
      { viaPageLinkSelfHeal: true }
    );

    expect(await storedReason()).toEqual({
      code: 'notion_database_resolved',
      via_page_link_selfheal: true,
    });
  });

  it('stores an unsupported-blocks signal when block types were skipped', async () => {
    await useCase.execute(
      'page-1',
      OWNER,
      12,
      undefined,
      0,
      undefined,
      undefined,
      undefined,
      { child_database: 2 }
    );

    expect(await storedReason()).toEqual({
      code: 'notion_unsupported_blocks',
      unsupported_blocks: { child_database: 2 },
    });
  });
  describe('for a free account, within the monthly card limit', () => {
    function completeWithinLimit(jobId: string, cardCount: number) {
      return useCase.execute(
        jobId,
        OWNER,
        cardCount,
        undefined,
        0,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        0,
        undefined,
        0,
        100
      );
    }

    it('completes and counts cards that still fit the month', async () => {
      await database('users')
        .where({ id: Number(OWNER) })
        .update({ cards_used_this_month: 40 });

      expect(await completeWithinLimit('page-1', 60)).toBe('completed');
      expect(await cardsUsed(database)).toBe(100);
    });

    it('reports over_limit and leaves the job open when the cards no longer fit', async () => {
      await database('users')
        .where({ id: Number(OWNER) })
        .update({ cards_used_this_month: 41 });

      expect(await completeWithinLimit('page-1', 60)).toBe('over_limit');
      expect(await jobStatus(database, 'page-1')).toBe('step3_building_deck');
      expect(await cardsUsed(database)).toBe(41);
    });

    it('still reports a cancelled job as cancelled', async () => {
      await database('jobs')
        .where({ object_id: 'page-1' })
        .update({ status: 'cancelled' });

      expect(await completeWithinLimit('page-1', 60)).toBe('cancelled');
      expect(await cardsUsed(database)).toBe(0);
    });
  });
});

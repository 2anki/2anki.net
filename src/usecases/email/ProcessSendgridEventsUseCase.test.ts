import { vi, type Mock } from 'vitest';
import {
  InMemorySuppressionEventsRepository,
  ISuppressionEventsRepository,
  RecordSuppressionEvent,
} from '../../data_layer/SuppressionEventsRepository';
import { emailHash } from '../../lib/emailHash';
import {
  ProcessSendgridEventsUseCase,
  SendgridEventProcessingError,
} from './ProcessSendgridEventsUseCase';
import { track } from '../../services/events/track';

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

const trackMock = track as Mock;
const OURS = ['magic-link-login'];

describe('ProcessSendgridEventsUseCase', () => {
  const address = 'bounced@example.com';

  beforeEach(() => {
    trackMock.mockReset();
  });

  it('tracks an email_delivery_event with category and type per recorded event', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    await useCase.execute([
      {
        email: address,
        event: 'delivered',
        sg_event_id: 'evt-track-1',
        timestamp: 1_780_000_000,
        category: ['magic-link-login'],
      },
      {
        email: address,
        event: 'open',
        sg_event_id: 'evt-track-2',
        timestamp: 1_780_000_000,
      },
    ]);

    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith('email_delivery_event', {
      props: { category: 'magic-link-login', event_type: 'delivered' },
    });
  });

  it('does not track a duplicate sg_event_id twice', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);
    const event = {
      email: address,
      event: 'delivered' as const,
      sg_event_id: 'evt-dup',
      timestamp: 1_780_000_000,
      category: 'deck-ready',
    };

    const result = await useCase.execute([event, event]);

    expect(result.duplicates).toBe(1);
    expect(trackMock).toHaveBeenCalledTimes(1);
  });

  it('persists a hard-suppression event and suppresses the address', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: address,
        event: 'bounce',
        sg_event_id: 'evt-1',
        timestamp: 1_780_000_000,
        category: OURS,
      },
    ]);

    expect(result).toEqual({
      recorded: 1,
      skipped: 0,
      duplicates: 0,
      categories: { 'magic-link-login': { bounce: 1 } },
    });
    expect(await repo.isSuppressed(emailHash(address))).toBe(true);
  });

  it.each(['re-engagement', 'abandoned-checkout-recovery'])(
    'records a late spam report for a retired %s email',
    async (category) => {
      const repo = new InMemorySuppressionEventsRepository();
      const useCase = new ProcessSendgridEventsUseCase(repo);

      const result = await useCase.execute([
        {
          email: 'late@x.com',
          event: 'spamreport',
          sg_event_id: 'e-retired',
          timestamp: 1,
          category: [category],
        },
      ]);

      expect(result.recorded).toBe(1);
      expect(result.skipped).toBe(0);
      expect(await repo.isSuppressed(emailHash('late@x.com'))).toBe(true);
    }
  );

  it('suppresses on each of the three hard event types', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: 'a@x.com',
        event: 'bounce',
        sg_event_id: 'e1',
        timestamp: 1,
        category: OURS,
      },
      {
        email: 'b@x.com',
        event: 'dropped',
        sg_event_id: 'e2',
        timestamp: 2,
        category: OURS,
      },
      {
        email: 'c@x.com',
        event: 'spamreport',
        sg_event_id: 'e3',
        timestamp: 3,
        category: OURS,
      },
    ]);

    expect(result.recorded).toBe(3);
    expect(await repo.isSuppressed(emailHash('a@x.com'))).toBe(true);
    expect(await repo.isSuppressed(emailHash('b@x.com'))).toBe(true);
    expect(await repo.isSuppressed(emailHash('c@x.com'))).toBe(true);
  });

  it('stores a bounce event of type blocked as blocked and does not suppress the address', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const record = vi.spyOn(repo, 'record');
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: address,
        event: 'bounce',
        type: 'blocked',
        sg_event_id: 'evt-blocked',
        timestamp: 1_780_000_000,
        category: OURS,
      },
    ]);

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'blocked' })
    );
    expect(result.categories).toEqual({
      'magic-link-login': { blocked: 1 },
    });
    expect(trackMock).toHaveBeenCalledWith('email_delivery_event', {
      props: { category: 'magic-link-login', event_type: 'blocked' },
    });
    expect(await repo.isSuppressed(emailHash(address))).toBe(false);
  });

  it('stores a bounce event of type bounce as bounce and suppresses the address', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const record = vi.spyOn(repo, 'record');
    const useCase = new ProcessSendgridEventsUseCase(repo);

    await useCase.execute([
      {
        email: address,
        event: 'bounce',
        type: 'bounce',
        sg_event_id: 'evt-hard',
        timestamp: 1_780_000_000,
        category: OURS,
      },
    ]);

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'bounce' })
    );
    expect(await repo.isSuppressed(emailHash(address))).toBe(true);
  });

  it('lets a later hard bounce suppress an address that was only blocked', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    await useCase.execute([
      {
        email: address,
        event: 'bounce',
        type: 'blocked',
        sg_event_id: 'evt-blocked-first',
        timestamp: 1_780_000_000,
        category: OURS,
      },
      {
        email: address,
        event: 'bounce',
        type: 'bounce',
        sg_event_id: 'evt-hard-later',
        timestamp: 1_780_000_100,
        category: OURS,
      },
    ]);

    expect(await repo.isSuppressed(emailHash(address))).toBe(true);
  });

  it('records a deferred event without suppressing the address', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    await useCase.execute([
      {
        email: address,
        event: 'deferred',
        sg_event_id: 'evt-deferred',
        timestamp: 1_780_000_000,
        category: OURS,
      },
    ]);

    expect(await repo.isSuppressed(emailHash(address))).toBe(false);
  });

  it('clears suppression when a later delivered event arrives', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    await useCase.execute([
      {
        email: address,
        event: 'bounce',
        sg_event_id: 'evt-bounce',
        timestamp: 1_780_000_000,
        category: OURS,
      },
      {
        email: address,
        event: 'delivered',
        sg_event_id: 'evt-delivered',
        timestamp: 1_780_000_100,
        category: OURS,
      },
    ]);

    expect(await repo.isSuppressed(emailHash(address))).toBe(false);
  });

  it('skips events we do not track', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      { email: address, event: 'open', sg_event_id: 'evt-open', timestamp: 1 },
      {
        email: address,
        event: 'click',
        sg_event_id: 'evt-click',
        timestamp: 2,
      },
    ]);

    expect(result).toEqual({
      recorded: 0,
      skipped: 2,
      duplicates: 0,
      categories: {},
    });
    expect(await repo.isSuppressed(emailHash(address))).toBe(false);
  });

  it('skips an event missing an email or sg_event_id', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      { event: 'bounce', sg_event_id: 'evt-no-email', timestamp: 1 },
      { email: address, event: 'bounce', timestamp: 2 },
    ]);

    expect(result).toEqual({
      recorded: 0,
      skipped: 2,
      duplicates: 0,
      categories: {},
    });
  });

  it('counts a duplicate SendGrid event id without double-recording', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const event = {
      email: address,
      event: 'bounce',
      sg_event_id: 'evt-1',
      timestamp: 1,
      category: OURS,
    };
    await useCase.execute([event]);
    const result = await useCase.execute([event]);

    expect(result).toEqual({
      recorded: 0,
      skipped: 0,
      duplicates: 1,
      categories: {},
    });
  });

  it('attributes a recorded event to its category (array form)', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: address,
        event: 'delivered',
        sg_event_id: 'evt-cat-array',
        timestamp: 1,
        category: ['ops-alert', 'deploy-failed'],
      },
    ]);

    expect(result.categories).toEqual({ 'ops-alert': { delivered: 1 } });
  });

  it('attributes a recorded event to its category (string form)', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: address,
        event: 'delivered',
        sg_event_id: 'evt-cat-string',
        timestamp: 1,
        category: 'magic-link-password-reset',
      },
    ]);

    expect(result.categories).toEqual({
      'magic-link-password-reset': { delivered: 1 },
    });
  });

  it('attributes an event to the first of our categories it carries', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: address,
        event: 'delivered',
        sg_event_id: 'evt-mixed',
        timestamp: 1,
        category: ['newsletter', 'deck-ready'],
      },
    ]);

    expect(result.categories).toEqual({ 'deck-ready': { delivered: 1 } });
  });

  it.each([
    ['no category', undefined],
    ['an empty category list', []],
    ['an empty category string', ''],
    ['a category this app does not send', 'newsletter'],
    ['only categories this app does not send', ['newsletter', 'promo']],
    ['a non-string category', 42],
  ])(
    'skips a bounce with %s: not stored, not tracked, not suppressing',
    async (_label, category) => {
      const repo = new InMemorySuppressionEventsRepository();
      const record = vi.spyOn(repo, 'record');
      const useCase = new ProcessSendgridEventsUseCase(repo);

      const result = await useCase.execute([
        {
          email: address,
          event: 'bounce',
          type: 'bounce',
          sg_event_id: 'evt-foreign',
          timestamp: 1,
          category,
        },
      ]);

      expect(result).toEqual({
        recorded: 0,
        skipped: 1,
        duplicates: 0,
        categories: {},
      });
      expect(record).not.toHaveBeenCalled();
      expect(trackMock).not.toHaveBeenCalled();
      expect(await repo.isSuppressed(emailHash(address))).toBe(false);
    }
  );

  it('aggregates per-category and per-event-type counts for the log summary', async () => {
    const repo = new InMemorySuppressionEventsRepository();
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const result = await useCase.execute([
      {
        email: 'a@x.com',
        event: 'delivered',
        sg_event_id: 'e1',
        timestamp: 1,
        category: 'magic-link-login',
      },
      {
        email: 'b@x.com',
        event: 'bounce',
        sg_event_id: 'e2',
        timestamp: 2,
        category: ['magic-link-login'],
      },
      {
        email: 'c@x.com',
        event: 'delivered',
        sg_event_id: 'e3',
        timestamp: 3,
        category: 'magic-link-password-reset',
      },
    ]);

    expect(result.categories).toEqual({
      'magic-link-login': { delivered: 1, bounce: 1 },
      'magic-link-password-reset': { delivered: 1 },
    });
    const categoryTotal = Object.values(result.categories)
      .flatMap((byEventType) => Object.values(byEventType))
      .reduce((sum, count) => sum + count, 0);
    expect(categoryTotal).toBe(result.recorded);
  });

  it('throws with the partial result when recording fails mid-batch', async () => {
    const failure = new Error('database unavailable');
    const repo: ISuppressionEventsRepository = {
      record: vi
        .fn<(event: RecordSuppressionEvent) => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(failure),
      isSuppressed: vi
        .fn<(value: string) => Promise<boolean>>()
        .mockResolvedValue(false),
    };
    const useCase = new ProcessSendgridEventsUseCase(repo);

    const events = [
      {
        email: 'a@x.com',
        event: 'delivered',
        sg_event_id: 'e1',
        timestamp: 1,
        category: 'magic-link-login',
      },
      {
        email: 'b@x.com',
        event: 'bounce',
        sg_event_id: 'e2',
        timestamp: 2,
        category: 'magic-link-login',
      },
    ];

    const caught = await useCase.execute(events).catch((err) => err);

    expect(caught).toBeInstanceOf(SendgridEventProcessingError);
    const error = caught as SendgridEventProcessingError;
    expect(error.cause).toBe(failure);
    expect(error.partial).toEqual({
      recorded: 1,
      skipped: 0,
      duplicates: 0,
      categories: { 'magic-link-login': { delivered: 1 } },
    });
    expect(repo.record).toHaveBeenCalledTimes(2);
  });
});

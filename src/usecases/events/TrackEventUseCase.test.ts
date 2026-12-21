import { vi, type Mock } from 'vitest';
import { TrackEventUseCase } from './TrackEventUseCase';
import { EventsSink } from '../../services/events/EventsSink';
import { IEventsRepository, EventRow } from '../../data_layer/EventsRepository';

function makeFakeRepository() {
  const inserted: EventRow[] = [];
  const repo: IEventsRepository = {
    insertEvents: vi.fn(async (rows) => {
      for (const r of rows) inserted.push(r);
    }),
    countByName: vi.fn(async () => 0),
    countDistinctUsers: vi.fn(async () => 0),
    countByNameForUser: vi.fn(async () => 0),
    lastEventAt: vi.fn(async () => null),
    groupPaywallShownByVariantAndSurface: vi.fn(async () => []),
    groupPaywallClicksByVariant: vi.fn(async () => []),
    groupUploadFunnel: vi.fn(async () => []),
    groupUploadFunnelByOrigin: vi.fn(async () => []),
    groupConversionFailedByReason: vi.fn(async () => ({
      paywall: 0,
      empty: 0,
      technical: 0,
    })),
  };
  return { repo, inserted };
}

describe('TrackEventUseCase', () => {
  it('records the event via the sink', async () => {
    const { repo } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    const useCase = new TrackEventUseCase(sink);
    useCase.execute({
      name: 'deck_downloaded',
      unknown: false,
      userId: 7,
      anonymousId: 'anon-abc',
      props: { source: 'upload' },
    });
    await sink.flush();
    expect(repo.insertEvents).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'deck_downloaded',
          user_id: 7,
          anonymous_id: 'anon-abc',
          props: { source: 'upload' },
        }),
      ])
    );
  });

  it('strips PII keys before recording', async () => {
    const { repo } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    const useCase = new TrackEventUseCase(sink);
    useCase.execute({
      name: 'deck_downloaded',
      unknown: false,
      userId: null,
      anonymousId: null,
      props: { email: 'x@x.com', source: 'notion', token: 'abc' },
    });
    await sink.flush();
    const [call] = (repo.insertEvents as Mock).mock.calls;
    expect(call[0][0].props).toEqual({ source: 'notion' });
  });

  it.each([
    ['native_import_attempted', { entry: 'drop', format: 'pdf' }],
    ['native_import_failed', { format: 'apkg', reason: 'unreadable' }],
    ['native_signin_gate_shown', { surface: 'chat' }],
  ])(
    'keeps the %s props and device_class through ingestion',
    async (name, eventProps) => {
      const { repo } = makeFakeRepository();
      const sink = new EventsSink(repo, { flushThreshold: 1 });
      const useCase = new TrackEventUseCase(sink);
      const props = { ...eventProps, device_class: 'iphone' };
      useCase.execute({
        name,
        unknown: false,
        userId: null,
        anonymousId: 'native-anon-3',
        props,
      });
      await sink.flush();
      const [call] = (repo.insertEvents as Mock).mock.calls;
      expect(call[0][0].props).toEqual(props);
    }
  );

  it('keeps producer_intent_captured prop keys through ingestion', async () => {
    const { repo } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    const useCase = new TrackEventUseCase(sink);
    useCase.execute({
      name: 'producer_intent_captured',
      unknown: false,
      userId: 42,
      anonymousId: null,
      props: {
        source: 'pricing_page',
        team_size: '2–10',
        purpose: 'MCAT tutoring for a cohort of students',
      },
    });
    await sink.flush();
    const [call] = (repo.insertEvents as Mock).mock.calls;
    expect(call[0][0].props).toEqual({
      source: 'pricing_page',
      team_size: '2–10',
      purpose: 'MCAT tutoring for a cohort of students',
    });
  });

  it('keeps the ref tag on a landing_page_viewed event', async () => {
    const { repo } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    const useCase = new TrackEventUseCase(sink);
    useCase.execute({
      name: 'landing_page_viewed',
      unknown: false,
      userId: null,
      anonymousId: null,
      props: { path: '/pricing/', ref: 'mcp' },
    });
    await sink.flush();
    const [call] = (repo.insertEvents as Mock).mock.calls;
    expect(call[0][0].props).toEqual({ path: '/pricing/', ref: 'mcp' });
  });

  it('strips the server-only order_source marker a client tries to forge', async () => {
    const { repo } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    const useCase = new TrackEventUseCase(sink);
    useCase.execute({
      name: 'paywall_upgrade_clicked',
      unknown: false,
      userId: null,
      anonymousId: 'anon-attacker',
      props: {
        order_source: 'stripe_webhook',
        gclid: 'forged',
        order_id: 'cs_forged',
        value_cents: 99999,
        currency: 'usd',
      },
    });
    await sink.flush();
    const [call] = (repo.insertEvents as Mock).mock.calls;
    expect(call[0][0].props).not.toHaveProperty('order_source');
  });

  it.each([
    'metric_tripwire_checked',
    'metric_tripwire_alert_sent',
    'weekly_ops_email_sent',
    'conversion_succeeded',
    'conversion_failed',
    'upload_started',
    'email_batch_sent',
    'inactive_users_deleted',
    'ai_spend_alert_sent',
    'ai_credits_exhausted',
    'ai_usage_recorded',
    'mcp_tool_called',
    'mcp_tool_result',
    'mcp_connection_completed',
    'connector_link_arrived',
    'signed_in_wall_split_exposed',
    'checkout_completed',
    'checkout_expired',
  ])(
    'drops a client-submitted %s so it cannot stand in for a server record',
    async (name) => {
      const { repo, inserted } = makeFakeRepository();
      const sink = new EventsSink(repo, { flushThreshold: 1 });
      const useCase = new TrackEventUseCase(sink);
      useCase.execute({
        name,
        unknown: false,
        userId: null,
        anonymousId: null,
        props: {
          metric: 'conversion_success',
          day: '2026-03-10',
          server_marker: true,
        },
      });
      await sink.flush();
      expect(inserted).toEqual([]);
    }
  );

  it('drops a signed-in client usage record so it cannot change their AI credits', async () => {
    const { repo, inserted } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    const useCase = new TrackEventUseCase(sink);
    useCase.execute({
      name: 'ai_usage_recorded',
      unknown: false,
      userId: 42,
      anonymousId: null,
      props: { cost_usd: -1000, model: 'claude', surface: 'upload' },
    });
    await sink.flush();
    expect(inserted).toEqual([]);
  });

  it('strips the server-only server_marker prop from any client event', async () => {
    const { repo, inserted } = makeFakeRepository();
    const sink = new EventsSink(repo, { flushThreshold: 1 });
    const useCase = new TrackEventUseCase(sink);
    useCase.execute({
      name: 'deck_downloaded',
      unknown: false,
      userId: null,
      anonymousId: null,
      props: { server_marker: true, source: 'upload' },
    });
    await sink.flush();
    expect(inserted.map((row) => row.props)).toEqual([{ source: 'upload' }]);
  });

  it('throws when props exceed 1KB', () => {
    const { repo } = makeFakeRepository();
    const sink = new EventsSink(repo);
    const useCase = new TrackEventUseCase(sink);
    expect(() =>
      useCase.execute({
        name: 'deck_downloaded',
        unknown: false,
        userId: null,
        anonymousId: null,
        props: { data: 'x'.repeat(1025) },
      })
    ).toThrow('1 KB');
  });
});

import { vi, type Mocked } from 'vitest';
import { RecordCheckoutExpiredUseCase } from './RecordCheckoutExpiredUseCase';
import type { EventsSink } from '../../services/events/EventsSink';

function makeEventsSink(): Mocked<Pick<EventsSink, 'record'>> {
  return { record: vi.fn() };
}

const SENT = { recovery: 'sent' } as const;

describe('RecordCheckoutExpiredUseCase', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each<
    [
      string,
      Record<string, string> | null,
      string | null,
      string,
      string | null,
    ]
  >([
    [
      'a Day Pass',
      { pass_kind: '24h', user_id: '42' },
      'payment',
      'pass',
      '24h',
    ],
    [
      'a Week Pass',
      { pass_kind: '7d', user_id: '42' },
      'payment',
      'pass',
      '7d',
    ],
    [
      'a Semester Pass',
      { pass_kind: '120d', user_id: '42' },
      'payment',
      'pass',
      '120d',
    ],
    [
      'a pass of a kind this code does not know',
      { pass_kind: 'lifetime-forever' },
      'payment',
      'pass',
      'other',
    ],
    [
      'a subscription',
      { user_id: '42', interval: 'month' },
      'subscription',
      'subscription',
      null,
    ],
    [
      'a credit pack',
      { credit_pack: '1', user_id: '42' },
      'payment',
      'credit_pack',
      null,
    ],
    ['a payment with no metadata', null, 'payment', 'unknown', null],
    ['a session with no mode or metadata', null, null, 'unknown', null],
  ])(
    'records the checkout kind for %s',
    (_label, metadata, mode, kind, passKind) => {
      const eventsSink = makeEventsSink();

      new RecordCheckoutExpiredUseCase(eventsSink).execute({
        metadata,
        mode,
        outcome: SENT,
      });

      expect(eventsSink.record).toHaveBeenCalledTimes(1);
      expect(eventsSink.record).toHaveBeenCalledWith({
        name: 'checkout_expired',
        props: expect.objectContaining({ kind, pass_kind: passKind }),
      });
    }
  );

  it.each<[string, Record<string, string> | null, string | null, boolean]>([
    [
      'a signed-in pass buyer',
      { pass_kind: '7d', user_id: '42', pass_buyer_authenticated: '1' },
      'payment',
      true,
    ],
    [
      'a pass bought without the signed-in marker',
      { pass_kind: '7d', user_id: '42' },
      'payment',
      false,
    ],
    [
      'an anonymous pass buyer',
      { pass_kind: '24h', pass_anonymous: '1' },
      'payment',
      false,
    ],
    [
      'a subscriber starting checkout from their account',
      { user_id: '42' },
      'subscription',
      true,
    ],
    [
      'a credit pack bought from an account',
      { credit_pack: '1', user_id: '42' },
      'payment',
      true,
    ],
    ['a session with no metadata', null, 'payment', false],
  ])('records whether %s was signed in', (_label, metadata, mode, signedIn) => {
    const eventsSink = makeEventsSink();

    new RecordCheckoutExpiredUseCase(eventsSink).execute({
      metadata,
      mode,
      outcome: SENT,
    });

    expect(eventsSink.record).toHaveBeenCalledWith({
      name: 'checkout_expired',
      props: expect.objectContaining({ buyer_signed_in: signedIn }),
    });
  });

  it('records a sent recovery email with no skip reason', () => {
    const eventsSink = makeEventsSink();

    new RecordCheckoutExpiredUseCase(eventsSink).execute({
      metadata: { pass_kind: '24h', pass_anonymous: '1' },
      mode: 'payment',
      outcome: SENT,
    });

    expect(eventsSink.record).toHaveBeenCalledWith({
      name: 'checkout_expired',
      props: {
        kind: 'pass',
        pass_kind: '24h',
        buyer_signed_in: false,
        recovery: 'sent',
        skip_reason: null,
      },
    });
  });

  it('records a skipped recovery email with its reason', () => {
    const eventsSink = makeEventsSink();

    new RecordCheckoutExpiredUseCase(eventsSink).execute({
      metadata: {
        pass_kind: '7d',
        user_id: '42',
        pass_buyer_authenticated: '1',
      },
      mode: 'payment',
      outcome: { recovery: 'skipped', skipReason: 'active_pass' },
    });

    expect(eventsSink.record).toHaveBeenCalledWith({
      name: 'checkout_expired',
      props: {
        kind: 'pass',
        pass_kind: '7d',
        buyer_signed_in: true,
        recovery: 'skipped',
        skip_reason: 'active_pass',
      },
    });
  });

  it('carries no identifier from the session metadata into the event', () => {
    const eventsSink = makeEventsSink();

    new RecordCheckoutExpiredUseCase(eventsSink).execute({
      metadata: {
        pass_kind: '7d',
        user_id: '42',
        pass_buyer_authenticated: '1',
        anon_id: 'anon-abc',
        ga_client_id: 'GA1.1.123',
        gclid: 'click-abc',
      },
      mode: 'payment',
      outcome: SENT,
    });

    const [row] = eventsSink.record.mock.calls[0];
    expect(Object.keys(row).sort()).toEqual(['name', 'props']);
    expect(Object.keys(row.props).sort()).toEqual([
      'buyer_signed_in',
      'kind',
      'pass_kind',
      'recovery',
      'skip_reason',
    ]);
  });

  it('swallows a failed event write and logs it without session detail', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const eventsSink = makeEventsSink();
    eventsSink.record.mockImplementation(() => {
      throw new TypeError('sink exploded for buyer@example.com');
    });

    expect(() =>
      new RecordCheckoutExpiredUseCase(eventsSink).execute({
        metadata: { pass_kind: '24h', user_id: '42' },
        mode: 'payment',
        outcome: SENT,
      })
    ).not.toThrow();
    expect(warn).toHaveBeenCalledWith('checkout.session.expired.event_failed', {
      error: 'TypeError',
    });
  });
});

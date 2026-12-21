import { vi } from 'vitest';
import { resetEventsSinkForTesting } from './eventsSinkInstance';
import * as eventsSinkInstance from './eventsSinkInstance';

vi.mock('./eventsSinkInstance', () => {
  const recorded: unknown[] = [];
  return {
    getEventsSink: () => ({
      record: vi.fn((row: unknown) => recorded.push(row)),
    }),
    resetEventsSinkForTesting: vi.fn(),
    __recorded: recorded,
  };
});

import { track } from './track';

function getRecorded() {
  return (eventsSinkInstance as unknown as { __recorded: unknown[] })
    .__recorded;
}

describe('track (server helper)', () => {
  beforeEach(() => {
    getRecorded().length = 0;
  });

  afterEach(() => {
    resetEventsSinkForTesting();
  });

  it('records an event with userId and anonymousId', () => {
    track('conversion_succeeded', {
      userId: 42,
      anonymousId: 'anon-123',
      props: { source: 'upload' },
    });
    expect(getRecorded()).toHaveLength(1);
    const row = getRecorded()[0] as Record<string, unknown>;
    expect(row.name).toBe('conversion_succeeded');
    expect(row.user_id).toBe(42);
    expect(row.anonymous_id).toBe('anon-123');
    expect(row.props).toEqual({ source: 'upload' });
  });

  it('strips PII keys from props before recording', () => {
    track('upload_error_chat_shown', {
      props: {
        email: 'user@example.com',
        token: 'secret',
        password: 'abc',
        filename: 'notes.zip',
        content: 'raw content',
        title: 'My page',
        source: 'upload',
        safe_key: 'ok',
      },
    });
    const row = getRecorded()[0] as Record<string, unknown>;
    expect(row.props).toEqual({ source: 'upload', safe_key: 'ok' });
  });

  it('keeps the disposable_address flag on account_created', () => {
    track('account_created', {
      userId: 7,
      props: { method: 'password', disposable_address: true },
    });
    const row = getRecorded()[0] as Record<string, unknown>;
    expect(row.props).toEqual({ method: 'password', disposable_address: true });
  });

  it('drops the event and does not record when props exceed 1KB', () => {
    const bigValue = 'x'.repeat(1025);
    track('conversion_succeeded', { props: { data: bigValue } });
    expect(getRecorded()).toHaveLength(0);
  });

  describe('checkout_completed with long attribution props', () => {
    const longClickId = 'c'.repeat(200);
    const longUtm = 'u'.repeat(100);
    const props = {
      plan: '24h',
      order_id: 'cs_test_123',
      value_cents: 600,
      currency: 'usd',
      gclid: longClickId,
      gbraid: longClickId,
      wbraid: longClickId,
      utm_source: longUtm,
      utm_medium: longUtm,
      utm_campaign: longUtm,
    };

    it('records the event without the campaign tags and keeps the click ids whole', () => {
      track('checkout_completed', { userId: 42, props });
      expect(getRecorded()).toHaveLength(1);
      const recorded = (getRecorded()[0] as { props: Record<string, unknown> })
        .props;
      expect(JSON.stringify(recorded).length).toBeLessThanOrEqual(1024);
      expect(recorded.gclid).toBe(longClickId);
      expect(recorded).not.toHaveProperty('utm_source');
      expect(recorded).not.toHaveProperty('utm_medium');
      expect(recorded).not.toHaveProperty('utm_campaign');
    });

    it('cuts the click ids only when dropping the campaign tags is not enough', () => {
      const hugeClickId = 'h'.repeat(700);
      track('checkout_completed', {
        userId: 42,
        props: { ...props, gclid: hugeClickId },
      });
      const recorded = (getRecorded()[0] as { props: Record<string, unknown> })
        .props;
      expect(recorded.gclid).toBe(hugeClickId.slice(0, 100));
      expect(recorded.gbraid).toBe(longClickId.slice(0, 100));
    });

    it('leaves the campaign tags alone when the props already fit', () => {
      track('checkout_completed', {
        userId: 42,
        props: { plan: '24h', gclid: 'abc', utm_source: 'google' },
      });
      const recorded = (getRecorded()[0] as { props: Record<string, unknown> })
        .props;
      expect(recorded).toEqual({
        plan: '24h',
        gclid: 'abc',
        utm_source: 'google',
      });
    });

    it('keeps the short identifying props untouched', () => {
      track('checkout_completed', { userId: 42, props });
      const recorded = (getRecorded()[0] as { props: Record<string, unknown> })
        .props;
      expect(recorded).toMatchObject({
        plan: '24h',
        order_id: 'cs_test_123',
        value_cents: 600,
        currency: 'usd',
      });
    });

    it('still drops the event when short props alone pass the cap', () => {
      track('checkout_completed', { props: { plan: 'x'.repeat(1025) } });
      expect(getRecorded()).toHaveLength(0);
    });

    it('leaves another event with the same oversized props dropped', () => {
      track('conversion_succeeded', { props });
      expect(getRecorded()).toHaveLength(0);
    });
  });

  it('falls back to null when userId and anonymousId are omitted', () => {
    track('deck_downloaded');
    const row = getRecorded()[0] as Record<string, unknown>;
    expect(row.user_id).toBeNull();
    expect(row.anonymous_id).toBeNull();
  });

  it('records an empty props object by default', () => {
    track('deck_downloaded', { userId: 1 });
    const row = getRecorded()[0] as Record<string, unknown>;
    expect(row.props).toEqual({});
  });
});

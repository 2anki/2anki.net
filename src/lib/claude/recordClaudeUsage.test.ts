import { vi, type Mock } from 'vitest';
import { recordClaudeUsage } from './recordClaudeUsage';
import { runOnGiftCredits } from './aiCredits/gift/giftFunding';
import { track } from '../../services/events/track';

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

const trackMock = track as Mock;

describe('recordClaudeUsage', () => {
  beforeEach(() => {
    trackMock.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tracks an ai_usage_recorded event with token counts nested under usage', () => {
    recordClaudeUsage({
      surface: 'chat',
      model: 'claude-sonnet-5',
      usage: {
        input_tokens: 1_000_000,
        output_tokens: 500_000,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 200_000,
      },
      userId: 42,
      durationMs: 1234,
    });

    expect(trackMock).toHaveBeenCalledWith('ai_usage_recorded', {
      userId: 42,
      anonymousPassId: null,
      props: {
        surface: 'chat',
        model: 'claude-sonnet-5',
        cost_usd: 2 + 5 + 0.2 * 2 * 0.1,
        duration_ms: 1234,
        usage: {
          input_tokens: 1_000_000,
          output_tokens: 500_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 200_000,
        },
      },
    });
  });

  it('marks a call that may not be billed so credits leave it out', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 0 },
      anonymousPassId: 7,
      billable: false,
    });

    expect(trackMock).toHaveBeenCalledWith(
      'ai_usage_recorded',
      expect.objectContaining({
        anonymousPassId: 7,
        props: expect.objectContaining({ billable: false }),
      })
    );
  });

  it('names the provider that wrote the cards when the caller gives one', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 10 },
      userId: 42,
      provider: 'anthropic',
    });

    expect(trackMock).toHaveBeenCalledWith(
      'ai_usage_recorded',
      expect.objectContaining({
        props: expect.objectContaining({ provider: 'anthropic' }),
      })
    );
  });

  it('persists the request id in the tracked props when one is known', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      userId: 42,
      requestId: '0f1e2d3c-4b5a-4697-8877-665544332211',
    });

    expect(trackMock).toHaveBeenCalledWith('ai_usage_recorded', {
      userId: 42,
      anonymousPassId: null,
      props: expect.objectContaining({
        request_id: '0f1e2d3c-4b5a-4697-8877-665544332211',
      }),
    });
  });

  it('attributes usage to an anonymous pass when no user id is present', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      anonymousPassId: 7,
    });

    expect(trackMock).toHaveBeenCalledWith('ai_usage_recorded', {
      userId: null,
      anonymousPassId: 7,
      props: expect.objectContaining({ surface: 'conversion' }),
    });
  });

  it('stamps the pass id into the log line when billing an anonymous pass', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      anonymousPassId: 7,
    });

    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('user=pass:7 input=100')
    );
  });

  it('omits request_id from the tracked props when none is known', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      userId: 42,
    });

    const props = trackMock.mock.calls[0][1].props as Record<string, unknown>;
    expect(props).not.toHaveProperty('request_id');
  });

  it('persists the document id so the cost of one document can be summed', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      userId: 42,
      documentId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    });

    expect(trackMock).toHaveBeenCalledWith('ai_usage_recorded', {
      userId: 42,
      anonymousPassId: null,
      props: expect.objectContaining({
        document_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      }),
    });
  });

  it('omits document_id from the tracked props when none is known', () => {
    recordClaudeUsage({
      surface: 'chat',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      userId: 42,
    });

    const props = trackMock.mock.calls[0][1].props as Record<string, unknown>;
    expect(props).not.toHaveProperty('document_id');
  });

  it('logs a claude-usage line with surface, model, user, and cost', () => {
    recordClaudeUsage({
      surface: 'file_conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
    });

    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining(
        '[claude-usage] surface=file_conversion model=claude-sonnet-5 user=anon input=100 output=50'
      )
    );
  });

  it('stamps the user id into the log line when provided', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
      userId: 21770,
    });

    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('user=21770 input=100')
    );
  });

  it('logs the thinking tokens the response reports, after output', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        output_tokens_details: { thinking_tokens: 30 },
      },
    });

    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('input=100 output=50 thinking=30 cache_create=0')
    );
  });

  it('keeps the tracked usage to the four token counts when thinking is reported', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        output_tokens_details: { thinking_tokens: 30 },
      },
    });

    expect(trackMock.mock.calls[0][1].props.usage).toEqual({
      input_tokens: 100,
      output_tokens: 50,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    });
  });

  it('leaves thinking off the line when the response reports no breakdown', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 100, output_tokens: 50 },
    });

    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('output=50 cache_create=0')
    );
  });

  it('records nothing when usage is missing', () => {
    recordClaudeUsage({
      surface: 'chat',
      model: 'claude-sonnet-5',
      usage: null,
    });
    expect(trackMock).not.toHaveBeenCalled();
  });

  it('never throws when the event sink is unavailable', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    trackMock.mockImplementation(() => {
      throw new Error('no database');
    });

    expect(() =>
      recordClaudeUsage({
        surface: 'chat',
        model: 'claude-sonnet-5',
        usage: { input_tokens: 1 },
      })
    ).not.toThrow();
  });
  it('stamps the request id on the usage line when one is known', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 10, output_tokens: 5 },
      userId: 42,
      requestId: '0f1e2d3c-4b5a-4697-8877-665544332211',
    });

    expect(info).toHaveBeenCalledWith(
      expect.stringContaining(
        'user=42 request=0f1e2d3c-4b5a-4697-8877-665544332211 input=10'
      )
    );
  });

  it('leaves the request id off the usage line when none is known', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    recordClaudeUsage({
      surface: 'chat',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 10, output_tokens: 5 },
      userId: null,
    });

    expect(info).toHaveBeenCalledWith(expect.not.stringContaining('request='));
  });
  it('stamps the gift that paid for a call on its usage event', async () => {
    await runOnGiftCredits(17, async () => {
      recordClaudeUsage({
        surface: 'conversion',
        model: 'claude-sonnet-5',
        usage: { input_tokens: 10, output_tokens: 5 },
        userId: 42,
      });
    });

    expect(trackMock).toHaveBeenCalledWith(
      'ai_usage_recorded',
      expect.objectContaining({
        userId: 42,
        props: expect.objectContaining({ gift_id: 17 }),
      })
    );
  });

  it('leaves gift_id off a call no gift paid for', () => {
    recordClaudeUsage({
      surface: 'conversion',
      model: 'claude-sonnet-5',
      usage: { input_tokens: 10, output_tokens: 5 },
      userId: 42,
    });

    const props = trackMock.mock.calls[0][1].props as Record<string, unknown>;
    expect(Object.keys(props)).not.toContain('gift_id');
  });
});

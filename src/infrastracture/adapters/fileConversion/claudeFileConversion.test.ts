import { vi, type Mock } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import {
  convertWithClaude,
  FileConversionError,
  unchargedFileConversion,
} from './claudeFileConversion';
import {
  AiCreditsExhaustedError,
  resetAiSpendClaims,
} from '../../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../../lib/claude/aiCredits/inflightReservations';
import { createAnthropicCardModelProvider } from '../../../lib/claude/providers/anthropicCardModel';
import * as trackModule from '../../../services/events/track';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../../../test/fakes/aiBudgetEdge';

vi.mock('../../../data_layer', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../../data_layer/createAiCreditReaders', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../../services/events/eventsSinkInstance', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

// The SDK rejects a non-streaming request whose max_tokens implies more than
// ten minutes of work: 60min * max_tokens / 128000 > 10min. Anything above this
// must stream, so the tests assert the streaming surface is the one used.
const SDK_NON_STREAMING_CEILING = Math.floor(128000 / 6);

const makeStream = (response: unknown) =>
  vi.fn().mockReturnValue({
    finalMessage: vi.fn().mockResolvedValue(response),
  });

const makeAnthropicMock = (responseText: string, stopReason = 'end_turn') => {
  const response = {
    content: [{ type: 'text', text: responseText }],
    stop_reason: stopReason,
  };
  return {
    messages: { stream: makeStream(response), create: vi.fn() },
    beta: {
      messages: { stream: makeStream(response), create: vi.fn() },
    },
  };
};

const makeFailingMock = (message: string) => {
  const stream = vi.fn().mockReturnValue({
    finalMessage: vi.fn().mockRejectedValue(new Error(message)),
  });
  return {
    messages: { stream, create: vi.fn() },
    beta: { messages: { stream, create: vi.fn() } },
  };
};

describe('convertWithClaude budget guard', () => {
  it('reads the balance of the signed-in user before converting', async () => {
    const mock = makeAnthropicMock('<p>ok</p>');
    const result = await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: 7, anonymousPassId: null }
    );
    expect(result).toBe('<p>ok</p>');
    expect(aiBudgetEdge.balanceReads).toBe(1);
    expect(aiBudgetEdge.readUserIds).toEqual([7]);
    expect(mock.messages.stream).toHaveBeenCalledTimes(1);
  });

  it('refuses a user with no credits left before Claude is called', async () => {
    const mock = makeAnthropicMock('<p>ok</p>');
    spendEveryCredit();
    await expect(
      convertWithClaude(
        createAnthropicCardModelProvider(mock as unknown as Anthropic),
        'system prompt',
        [{ type: 'text', text: 'user text' }],
        { userId: 7, anonymousPassId: null }
      )
    ).rejects.toBeInstanceOf(AiCreditsExhaustedError);
    expect(aiBudgetEdge.balanceReads).toBe(1);
    expect(aiBudgetEdge.readUserIds).toEqual([7]);
    expect(mock.messages.stream).not.toHaveBeenCalled();
    expect(mock.beta.messages.stream).not.toHaveBeenCalled();
  });
});

describe('convertWithClaude for an uncharged read', () => {
  const readUsage = {
    content: [{ type: 'text', text: '<p>read</p>' }],
    stop_reason: 'end_turn',
    model: 'claude-sonnet-5',
    usage: { input_tokens: 1200, output_tokens: 300 },
  };

  function usageRecorded(trackSpy: { mock: { calls: unknown[][] } }) {
    return trackSpy.mock.calls.filter(
      ([event]) => event === 'ai_usage_recorded'
    );
  }

  it.each([
    ['a user with credits left', () => undefined],
    ['a user with no credits left', spendEveryCredit],
  ])(
    'records the read against %s without a charge or a balance read',
    async (_label, setCredits) => {
      setCredits();
      const mock = {
        messages: { stream: makeStream(readUsage), create: vi.fn() },
      };
      const trackSpy = vi
        .spyOn(trackModule, 'track')
        .mockImplementation(() => undefined);
      vi.spyOn(console, 'info').mockImplementation(() => undefined);

      try {
        const result = await convertWithClaude(
          createAnthropicCardModelProvider(mock as unknown as Anthropic),
          'system prompt',
          [{ type: 'text', text: 'user text' }],
          unchargedFileConversion('zip_image_quiz', {
            userId: 7,
            anonymousPassId: null,
            requestId: 'req-zip-1',
          })
        );

        expect(result).toBe('<p>read</p>');
        expect(aiBudgetEdge.balanceReads).toBe(0);
        const recorded = usageRecorded(trackSpy);
        expect(recorded).toHaveLength(1);
        const [, payload] = recorded[0] as [
          string,
          {
            userId: number | null;
            anonymousPassId: number | null;
            props: Record<string, unknown>;
          },
        ];
        expect(payload.userId).toBe(7);
        expect(payload.anonymousPassId).toBeNull();
        expect(payload.props).toMatchObject({
          surface: 'zip_image_quiz',
          provider: 'anthropic',
          billable: false,
          request_id: 'req-zip-1',
          usage: { input_tokens: 1200, output_tokens: 300 },
        });
        expect(payload.props.gift_id).toBeUndefined();
        expect(payload.props.paid_with).toBeUndefined();
      } finally {
        trackSpy.mockRestore();
      }
    }
  );

  it('records a read for an anonymous pass against the pass', async () => {
    const mock = {
      messages: { stream: makeStream(readUsage), create: vi.fn() },
    };
    const trackSpy = vi
      .spyOn(trackModule, 'track')
      .mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      await convertWithClaude(
        createAnthropicCardModelProvider(mock as unknown as Anthropic),
        'system prompt',
        [{ type: 'text', text: 'user text' }],
        unchargedFileConversion('zip_image_quiz', {
          userId: null,
          anonymousPassId: 31,
        })
      );

      expect(aiBudgetEdge.readPassIds).toEqual([]);
      const [, payload] = usageRecorded(trackSpy)[0] as [
        string,
        { anonymousPassId: number | null; props: Record<string, unknown> },
      ];
      expect(payload.anonymousPassId).toBe(31);
      expect(payload.props.billable).toBe(false);
    } finally {
      trackSpy.mockRestore();
    }
  });
});

describe('convertWithClaude', () => {
  it('returns the text content from the API response', async () => {
    const mock = makeAnthropicMock('<ul class="toggle"><li>Q</li></ul>');
    const result = await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );
    expect(result).toBe('<ul class="toggle"><li>Q</li></ul>');
  });

  it('throws FileConversionError when the API call fails', async () => {
    const mock = makeFailingMock('API unavailable');
    await expect(
      convertWithClaude(
        createAnthropicCardModelProvider(mock as unknown as Anthropic),
        'system prompt',
        [{ type: 'text', text: 'user text' }],
        { userId: null, anonymousPassId: null }
      )
    ).rejects.toBeInstanceOf(FileConversionError);
  });

  it('throws FileConversionError with upstream message when API fails', async () => {
    const mock = makeFailingMock('rate limit exceeded');
    await expect(
      convertWithClaude(
        createAnthropicCardModelProvider(mock as unknown as Anthropic),
        'system prompt',
        [{ type: 'text', text: 'user text' }],
        { userId: null, anonymousPassId: null }
      )
    ).rejects.toMatchObject({ message: 'rate limit exceeded' });
  });

  it('passes cache_control ephemeral on the system prompt block', async () => {
    const mock = makeAnthropicMock('<p>result</p>');
    await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'my system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );

    const callArg = (mock.messages.stream as Mock).mock.calls[0][0];
    expect(callArg.system).toEqual([
      {
        type: 'text',
        text: 'my system prompt',
        cache_control: { type: 'ephemeral' },
      },
    ]);
  });

  it('uses the streaming messages API, never the beta surface', async () => {
    const mock = makeAnthropicMock('<p>result</p>');
    await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );

    expect(mock.messages.stream).toHaveBeenCalled();
    expect(mock.beta.messages.stream).not.toHaveBeenCalled();
  });

  it('never uses the non-streaming API, which would throw at this max_tokens', async () => {
    const mock = makeAnthropicMock('<p>result</p>');
    await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );

    expect(mock.messages.create).not.toHaveBeenCalled();
    expect(mock.beta.messages.create).not.toHaveBeenCalled();
  });

  it('uses 32768 max_tokens, above the SDK non-streaming ceiling', async () => {
    const mock = makeAnthropicMock('<p>result</p>');
    await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );

    const callArg = (mock.messages.stream as Mock).mock.calls[0][0];
    expect(callArg.max_tokens).toBe(32768);
    expect(callArg.max_tokens).toBeGreaterThan(SDK_NON_STREAMING_CEILING);
  });

  it('throws instead of returning a silently truncated document', async () => {
    const mock = makeAnthropicMock('<p>first half of the docu', 'max_tokens');

    await expect(
      convertWithClaude(
        createAnthropicCardModelProvider(mock as unknown as Anthropic),
        'system prompt',
        [{ type: 'text', text: 'user text' }],
        { userId: null, anonymousPassId: null }
      )
    ).rejects.toThrow(/too large to convert in one pass/);
  });

  it('answers a declined document with the refusal, sent once', async () => {
    const mock = makeAnthropicMock('', 'refusal');

    await expect(
      convertWithClaude(
        createAnthropicCardModelProvider(mock as unknown as Anthropic),
        'system prompt',
        [{ type: 'text', text: 'user text' }],
        { userId: null, anonymousPassId: null }
      )
    ).rejects.toMatchObject({ name: 'ClaudeRefusalError' });
    expect(mock.messages.stream).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['nothing', '', false],
    ['only whitespace', '  \n ', false],
    ['some text', '<p>Q1</p>', true],
  ])(
    'bills a declined document that wrote %s only when it wrote something',
    async (_label, text, billed) => {
      const response = {
        content: [{ type: 'text', text }],
        stop_reason: 'refusal',
        model: 'claude-sonnet-5',
        usage: { input_tokens: 100, output_tokens: 0 },
      };
      const mock = {
        messages: { stream: makeStream(response), create: vi.fn() },
      };
      const trackSpy = vi
        .spyOn(trackModule, 'track')
        .mockImplementation(() => undefined);
      vi.spyOn(console, 'info').mockImplementation(() => undefined);

      try {
        await convertWithClaude(
          createAnthropicCardModelProvider(mock as unknown as Anthropic),
          'system prompt',
          [{ type: 'text', text: 'user text' }],
          { userId: null, anonymousPassId: 7 }
        ).catch(() => undefined);

        expect(aiBudgetEdge.readPassIds).toEqual([7]);
        expect(trackSpy).toHaveBeenCalledTimes(1);
        const props = (
          trackSpy.mock.calls[0][1] as { props: Record<string, unknown> }
        ).props;
        expect(props.billable).toBe(billed ? undefined : false);
      } finally {
        trackSpy.mockRestore();
      }
    }
  );

  it('keeps what Claude wrote before declining', async () => {
    const mock = makeAnthropicMock('<p>Q1</p>', 'refusal');

    await expect(
      convertWithClaude(
        createAnthropicCardModelProvider(mock as unknown as Anthropic),
        'system prompt',
        [{ type: 'text', text: 'user text' }],
        { userId: null, anonymousPassId: null }
      )
    ).resolves.toBe('<p>Q1</p>');
  });

  it('joins every text block instead of reading only the first', async () => {
    const mock = makeAnthropicMock('');
    (mock.messages.stream as Mock).mockReturnValue({
      finalMessage: vi.fn().mockResolvedValue({
        content: [
          { type: 'text', text: '<p>part one</p>' },
          { type: 'text', text: '<p>part two</p>' },
        ],
        stop_reason: 'end_turn',
      }),
    });

    const result = await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );
    expect(result).toBe('<p>part one</p><p>part two</p>');
  });

  it('uses the default model when CLAUDE_FILE_CONVERSION_MODEL is unset', async () => {
    const mock = makeAnthropicMock('<p>result</p>');
    delete process.env.CLAUDE_FILE_CONVERSION_MODEL;
    await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );

    const callArg = (mock.messages.stream as Mock).mock.calls[0][0];
    expect(callArg.model).toBe('claude-sonnet-5');
  });

  it('uses CLAUDE_FILE_CONVERSION_MODEL env when set', async () => {
    const mock = makeAnthropicMock('<p>result</p>');
    process.env.CLAUDE_FILE_CONVERSION_MODEL = 'claude-opus-4-5';
    await convertWithClaude(
      createAnthropicCardModelProvider(mock as unknown as Anthropic),
      'system prompt',
      [{ type: 'text', text: 'user text' }],
      { userId: null, anonymousPassId: null }
    );
    delete process.env.CLAUDE_FILE_CONVERSION_MODEL;

    const callArg = (mock.messages.stream as Mock).mock.calls[0][0];
    expect(callArg.model).toBe('claude-opus-4-5');
  });
});

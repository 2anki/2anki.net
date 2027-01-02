import { vi, type Mock } from 'vitest';

import { createMistralCardModelProvider } from './mistralCardModel';
import { isClaudeApiError } from '../../errors/claudeApiError';
import type { ProviderOutOfCreditAlert } from './providerOutOfCreditAlert';
import {
  createMistralEdge,
  type MistralEdge,
} from '../../../test/fakes/mistralEdge';

const API_KEY = 'mistral-test-key-timeout';

const timeoutError = () =>
  new DOMException('The operation was aborted due to timeout', 'TimeoutError');

let edge: MistralEdge;
let sleep: Mock<(ms: number) => Promise<void>>;
let alertOutOfCredit: Mock<ProviderOutOfCreditAlert>;

beforeEach(() => {
  edge = createMistralEdge();
  sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
  alertOutOfCredit = vi
    .fn<ProviderOutOfCreditAlert>()
    .mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function providerWith(fetch: MistralEdge['fetch']) {
  return createMistralCardModelProvider(API_KEY, {
    alertOutOfCredit,
    sleep,
    fetch,
  });
}

const writeChunk = (provider: ReturnType<typeof providerWith>) =>
  provider.writeChunkCards({
    systemPrompt: 'Write cards.',
    documentPart: '<p>Leaves make sugar.</p>',
    jobPart: 'Make two cards.',
    maxTokens: 32768,
    onText: () => undefined,
  });

describe('the Mistral provider when its request times out', () => {
  it('sends every request with a signal that has not fired yet', async () => {
    const send = vi.fn<MistralEdge['fetch']>().mockImplementation(edge.fetch);
    edge.answers.push({ text: '[]' });

    await writeChunk(providerWith(send));

    const init = send.mock.calls[0][1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.signal?.aborted).toBe(false);
  });

  it('retries a request that timed out before any text arrived', async () => {
    const send = vi
      .fn<MistralEdge['fetch']>()
      .mockRejectedValueOnce(timeoutError())
      .mockImplementation(edge.fetch);
    edge.answers.push({ text: '[]' });

    const reply = await writeChunk(providerWith(send));

    expect(reply).toMatchObject({ text: '[]' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not retry a stream that timed out after text was streamed', async () => {
    const send: MistralEdge['fetch'] = async (url, init) => {
      const response = await edge.fetch(url, init);
      const inner = response.body!.getReader();
      let reads = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          reads += 1;
          if (reads === 1) {
            const first = await inner.read();
            if (first.value) controller.enqueue(first.value);
          } else {
            controller.error(timeoutError());
          }
        },
      });
      return new Response(body, {
        status: response.status,
        headers: response.headers,
      });
    };
    edge.answers.push(
      { text: 'partial', endsAfterFirstDelta: 'connection_lost' },
      { text: 'should not be asked' }
    );

    const error = await writeChunk(providerWith(send)).then(
      () => undefined,
      (failure: unknown) => failure
    );

    expect((error as Error).name).toBe('MistralConnectionError');
    expect(isClaudeApiError(error)).toBe(true);
    expect(edge.requests).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

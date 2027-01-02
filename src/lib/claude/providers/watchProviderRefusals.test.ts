import { vi } from 'vitest';
import {
  AiProviderStoppedError,
  AiProviderUnavailableError,
} from './AiProviderUnavailableError';
import type { CardModelProvider, CardModelReply } from './CardModelProvider';
import { watchProviderRefusals } from './watchProviderRefusals';

const REPLY: CardModelReply = {
  text: '[]',
  stop: 'end',
  providerStopReason: null,
  model: 'gpt-test',
  usage: null,
};

function providerAnswering(
  writeChunkCards: CardModelProvider['writeChunkCards']
): CardModelProvider {
  return {
    id: 'openai',
    cardModel: 'gpt-test',
    writeChunkCards,
    readPdfPage: vi.fn(async () => REPLY),
    convertFile: vi.fn(async () => REPLY),
    chatTurn: vi.fn(async () => ({ ...REPLY, toolCalls: [] })),
    suggestTags: vi.fn(async () => REPLY),
    designNoteType: vi.fn(async () => REPLY),
    readPhoto: vi.fn(async () => REPLY),
    isTransientError: vi.fn(() => true),
  };
}

const CHUNK_REQUEST = {
  systemPrompt: 'sys',
  documentPart: 'doc',
  jobPart: 'job',
  maxTokens: 10,
  onText: () => undefined,
};

describe('watchProviderRefusals', () => {
  it('tells the watcher about a mid-run refusal and still throws it', async () => {
    const refusal = new AiProviderStoppedError();
    const onRefused = vi.fn();
    const watched = watchProviderRefusals(
      providerAnswering(async () => {
        throw refusal;
      }),
      onRefused
    );

    await expect(watched.writeChunkCards(CHUNK_REQUEST)).rejects.toBe(refusal);
    expect(onRefused).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an outage', new Error('connection reset')],
    ['a provider no longer offered', new AiProviderUnavailableError()],
  ])(
    'passes %s through without telling the watcher',
    async (_label, outage) => {
      const onRefused = vi.fn();
      const watched = watchProviderRefusals(
        providerAnswering(async () => {
          throw outage;
        }),
        onRefused
      );

      await expect(watched.writeChunkCards(CHUNK_REQUEST)).rejects.toBe(outage);
      expect(onRefused).not.toHaveBeenCalled();
    }
  );

  it('returns the reply and keeps the provider id, model and transient check', async () => {
    const onRefused = vi.fn();
    const provider = providerAnswering(async () => REPLY);
    const watched = watchProviderRefusals(provider, onRefused);

    await expect(watched.writeChunkCards(CHUNK_REQUEST)).resolves.toBe(REPLY);
    expect(watched).toMatchObject({ id: 'openai', cardModel: 'gpt-test' });
    expect(watched.isTransientError(new Error('x'))).toBe(true);
    expect(provider.isTransientError).toHaveBeenCalledTimes(1);
    expect(onRefused).not.toHaveBeenCalled();
  });
});

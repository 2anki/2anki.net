import { BUILT_CARD_MODEL_PROVIDERS } from '../../lib/claude/providers/builtCardModelProviders';
import type {
  CardModelProvider,
  CardModelProviderId,
} from '../../lib/claude/providers/CardModelProvider';

const original = new Map(BUILT_CARD_MODEL_PROVIDERS);

export const fakeProviderCalls: string[] = [];

function fakeProvider(id: CardModelProviderId): CardModelProvider {
  const answer = (call: string) => () => {
    fakeProviderCalls.push(`${id}.${call}`);
    return Promise.reject(new Error('the fake provider writes no cards'));
  };
  return {
    id,
    cardModel: 'fake-model',
    isTransientError: () => false,
    writeChunkCards: answer('writeChunkCards'),
    readPdfPage: answer('readPdfPage'),
    convertFile: answer('convertFile'),
    chatTurn: answer('chatTurn'),
    suggestTags: answer('suggestTags'),
    designNoteType: answer('designNoteType'),
    readPhoto: answer('readPhoto'),
  };
}

export function onlyBuiltProviders(...ids: CardModelProviderId[]): void {
  fakeProviderCalls.length = 0;
  BUILT_CARD_MODEL_PROVIDERS.clear();
  for (const id of ids) {
    BUILT_CARD_MODEL_PROVIDERS.set(id, () => fakeProvider(id));
  }
}

export function restoreBuiltProviders(): void {
  fakeProviderCalls.length = 0;
  BUILT_CARD_MODEL_PROVIDERS.clear();
  for (const [id, build] of original) {
    BUILT_CARD_MODEL_PROVIDERS.set(id, build);
  }
}

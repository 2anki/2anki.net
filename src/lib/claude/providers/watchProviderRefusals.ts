import { AiProviderStoppedError } from './AiProviderUnavailableError';
import type { CardModelProvider } from './CardModelProvider';

async function noticingRefusal<T>(
  call: () => Promise<T>,
  onRefused: () => void
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof AiProviderStoppedError) onRefused();
    throw error;
  }
}

// A document's chunks and pages each settle on their own, so one the chosen
// provider refused can vanish inside a deck that still ships. This tells the
// caller it happened without changing what any call returns or throws.
export function watchProviderRefusals(
  provider: CardModelProvider,
  onRefused: () => void
): CardModelProvider {
  return {
    id: provider.id,
    cardModel: provider.cardModel,
    cardInstructions: provider.cardInstructions,
    writeChunkCards: (request) =>
      noticingRefusal(() => provider.writeChunkCards(request), onRefused),
    readPdfPage: (request) =>
      noticingRefusal(() => provider.readPdfPage(request), onRefused),
    convertFile: (request) =>
      noticingRefusal(() => provider.convertFile(request), onRefused),
    chatTurn: (request) =>
      noticingRefusal(() => provider.chatTurn(request), onRefused),
    suggestTags: (request) =>
      noticingRefusal(() => provider.suggestTags(request), onRefused),
    designNoteType: (request) =>
      noticingRefusal(() => provider.designNoteType(request), onRefused),
    readPhoto: (request) =>
      noticingRefusal(() => provider.readPhoto(request), onRefused),
    isTransientError: (error) => provider.isTransientError(error),
  };
}

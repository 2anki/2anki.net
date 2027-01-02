import { AiProviderUnavailableError } from './AiProviderUnavailableError';

export const AI_PROVIDER_CHANGED_MESSAGE =
  "You changed AI provider, so this file wasn't converted. Upload it again.";

export class AiProviderChangedError extends AiProviderUnavailableError {
  constructor() {
    super(AI_PROVIDER_CHANGED_MESSAGE, 'ai_provider_changed');
  }
}

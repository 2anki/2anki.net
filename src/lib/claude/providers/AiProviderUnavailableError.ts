import { HttpCodedError } from '../../errors/HttpCodedError';

export const AI_PROVIDER_UNAVAILABLE_MESSAGE =
  "The AI provider you picked isn't available right now. Nothing was sent and no credits were used. Pick another one on your account page.";

export class AiProviderUnavailableError extends HttpCodedError {
  constructor() {
    super(AI_PROVIDER_UNAVAILABLE_MESSAGE, 409, 'ai_provider_unavailable');
  }
}

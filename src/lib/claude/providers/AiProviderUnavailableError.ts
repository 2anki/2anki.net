import { HttpCodedError } from '../../errors/HttpCodedError';

export const AI_PROVIDER_UNAVAILABLE_MESSAGE =
  "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page.";

export class AiProviderUnavailableError extends HttpCodedError {
  constructor(
    message = AI_PROVIDER_UNAVAILABLE_MESSAGE,
    code = 'ai_provider_unavailable'
  ) {
    super(message, 409, code);
  }
}

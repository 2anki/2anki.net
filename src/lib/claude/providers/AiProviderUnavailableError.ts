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

// The chosen provider took the request and refused it mid-run (out of its own
// credit or at its spend cap), unlike a provider that is no longer offered.
// Only this one lets an upload keep the cards already written. It keeps the
// parent's name, which job failure reasons and expected-state checks read.
export class AiProviderStoppedError extends AiProviderUnavailableError {
  constructor() {
    super();
    this.name = 'AiProviderUnavailableError';
  }
}

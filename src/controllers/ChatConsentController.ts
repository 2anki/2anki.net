import { Request, Response } from 'express';
import type { SetChatConsentUseCase } from '../usecases/chat/SetChatConsentUseCase';
import type { CardModelProviderId } from '../lib/claude/providers/CardModelProvider';
import { parseAiProviderId } from '../lib/claude/providers/aiProviderOffer';

const PROVIDER_WHEN_UNNAMED: CardModelProviderId = 'anthropic';

function providerShownToUser(body: unknown): CardModelProviderId | null {
  const named =
    typeof body === 'object' && body !== null
      ? (body as { provider?: unknown }).provider
      : undefined;
  if (named == null) {
    return PROVIDER_WHEN_UNNAMED;
  }
  return parseAiProviderId(named);
}

class ChatConsentController {
  constructor(private readonly useCase: SetChatConsentUseCase) {}

  async recordConsent(req: Request, res: Response): Promise<void> {
    const provider = providerShownToUser(req.body);
    if (provider == null) {
      res.status(400).json({ error: 'invalid_provider' });
      return;
    }
    const owner = res.locals.owner as number;
    await this.useCase.execute(owner, provider);
    res.sendStatus(204);
  }
}

export default ChatConsentController;

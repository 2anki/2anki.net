import type { PitchPlacement } from '../../data_layer/PitchDismissalsRepository';

const MS_100_YEARS = 100 * 365 * 24 * 60 * 60 * 1000;

interface DismissalLookupPort {
  findActiveDismissal(
    userId: string,
    placement: PitchPlacement,
    windowMs: number
  ): Promise<unknown>;
}

interface ProducerPromptResult {
  producerPrompt: boolean;
}

export class ShouldShowProducerPromptUseCase {
  constructor(private readonly dismissalRepo: DismissalLookupPort) {}

  async execute(userId: string): Promise<ProducerPromptResult> {
    const dismissed = await this.dismissalRepo.findActiveDismissal(
      userId,
      'producer_prompt',
      MS_100_YEARS
    );
    return { producerPrompt: dismissed == null };
  }
}

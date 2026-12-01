import { ShouldShowProducerPromptUseCase } from './ShouldShowProducerPromptUseCase';
import type { PitchPlacement } from '../../data_layer/PitchDismissalsRepository';

function makeDismissalRepo(
  dismissals: Array<{
    user_id: string;
    placement: PitchPlacement;
    dismissed_at: Date;
  }>
) {
  return {
    async findActiveDismissal(
      userId: string,
      placement: PitchPlacement,
      windowMs: number
    ) {
      const cutoff = new Date(Date.now() - windowMs);
      return dismissals.find(
        (d) =>
          d.user_id === userId &&
          d.placement === placement &&
          d.dismissed_at >= cutoff
      );
    },
  };
}

describe('ShouldShowProducerPromptUseCase', () => {
  it('answers only whether to show the producer prompt, with no Auto Sync offer flags', async () => {
    const useCase = new ShouldShowProducerPromptUseCase(makeDismissalRepo([]));

    expect(await useCase.execute('u1')).toEqual({ producerPrompt: true });
  });

  it('hides the producer prompt once producer_prompt is dismissed', async () => {
    const useCase = new ShouldShowProducerPromptUseCase(
      makeDismissalRepo([
        {
          user_id: 'u1',
          placement: 'producer_prompt',
          dismissed_at: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000),
        },
      ])
    );

    expect(await useCase.execute('u1')).toEqual({ producerPrompt: false });
  });

  it('keeps showing it to a user whose dismissal was for another placement', async () => {
    const useCase = new ShouldShowProducerPromptUseCase(
      makeDismissalRepo([
        {
          user_id: 'u1',
          placement: 'account_banner',
          dismissed_at: new Date(),
        },
      ])
    );

    expect(await useCase.execute('u1')).toEqual({ producerPrompt: true });
  });
});

import type { QueryClient } from '@tanstack/react-query';
import type { AiGiftStatus } from '../backend/aiGift';
import { turnOffUploadAi } from '../data_layer/aiChoice';
import { noteSessionAiProvider } from '../data_layer/aiConsent';
import { AI_GIFT_QUERY_KEY } from '../hooks/useAiGift';
import type { AiProviderId, AiProvidersSession } from './aiProviders';

interface SessionWithAiProviders {
  aiProviders?: AiProvidersSession | null;
}

export function turnAiOff(queryClient: QueryClient): void {
  turnOffUploadAi();
  queryClient.setQueryData<AiGiftStatus>([...AI_GIFT_QUERY_KEY, true], (gift) =>
    gift?.state === 'open' || gift?.state === 'claimed'
      ? { ...gift, switchOnByDefault: false }
      : gift
  );
  queryClient.invalidateQueries({ queryKey: AI_GIFT_QUERY_KEY });
}

export function keepAiProviderChoice(
  queryClient: QueryClient,
  chosen: AiProviderId
): void {
  noteSessionAiProvider(chosen);
  turnAiOff(queryClient);
  queryClient.setQueryData<SessionWithAiProviders>(['userLocals'], (session) =>
    session == null
      ? session
      : {
          ...session,
          aiProviders: {
            offered: session.aiProviders?.offered ?? [chosen],
            chosen,
          },
        }
  );
  queryClient.invalidateQueries({ queryKey: ['userLocals'] });
}

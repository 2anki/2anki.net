import { useQuery } from '@tanstack/react-query';
import { getCardUsage, CardUsageResponse } from '../backend/getCardUsage';
import { useUserLocals } from './useUserLocals';

export const CARD_USAGE_QUERY_KEY = ['cardUsage'] as const;

interface CardUsageState extends CardUsageResponse {
  loading: boolean;
}

export const useCardUsage = (enabled: boolean): CardUsageState | null => {
  const {
    data: userLocals,
    isLoading: sessionLoading,
    isError: sessionFailed,
  } = useUserLocals();
  const sessionUnknown = sessionFailed && userLocals == null;
  const signedInUserId = userLocals?.user?.id ?? null;
  const { data, isFetching } = useQuery({
    queryKey: [...CARD_USAGE_QUERY_KEY, signedInUserId],
    queryFn: getCardUsage,
    enabled:
      enabled && !sessionLoading && !sessionUnknown && signedInUserId != null,
  });

  if (!enabled || sessionUnknown) {
    return null;
  }

  if (data == null) {
    return {
      cards_used: 0,
      cards_limit: 100,
      unlimited: false,
      loading: isFetching || sessionLoading,
    };
  }

  return { ...data, loading: false };
};

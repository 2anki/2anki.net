import { useQuery } from '@tanstack/react-query';
import { getCardUsage, CardUsageResponse } from '../backend/getCardUsage';
import { useUserLocals } from './useUserLocals';

export const CARD_USAGE_QUERY_KEY = ['cardUsage'] as const;

interface CardUsageState extends CardUsageResponse {
  loading: boolean;
  unavailable?: true;
}

export const useCardUsage = (enabled: boolean): CardUsageState | null => {
  const {
    data: userLocals,
    isLoading: sessionLoading,
    isError: sessionFailed,
  } = useUserLocals();
  const sessionUnknown = sessionFailed && userLocals == null;
  const signedInUserId = userLocals?.user?.id ?? null;
  const { data, isFetching, isPaused, isSuccess, isError } = useQuery({
    queryKey: [...CARD_USAGE_QUERY_KEY, signedInUserId],
    queryFn: getCardUsage,
    enabled:
      enabled && !sessionLoading && !sessionUnknown && signedInUserId != null,
  });

  if (!enabled || sessionUnknown) {
    return null;
  }

  if (data == null) {
    const fallback = {
      cards_used: 0,
      cards_limit: 100,
      unlimited: false,
      loading: isFetching || isPaused || sessionLoading,
    };
    return isSuccess || isError ? { ...fallback, unavailable: true } : fallback;
  }

  return { ...data, loading: false };
};

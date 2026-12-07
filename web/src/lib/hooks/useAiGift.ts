import { useQuery, type QueryClient } from '@tanstack/react-query';
import { getAiGift, type AiGiftStatus } from '../backend/aiGift';

export const AI_GIFT_QUERY_KEY = ['aiGift'] as const;

// Keyed by whether the caller is signed in, and deliberately not subscribed to
// the user locals query: the header mounts this as soon as the session is
// known, and a new locals observer on a failed read restarts that read, which
// unmounts and remounts the header in a loop.
export function useAiGift(signedIn: boolean): AiGiftStatus | null {
  const { data } = useQuery({
    queryKey: [...AI_GIFT_QUERY_KEY, signedIn],
    queryFn: getAiGift,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  return data ?? null;
}

const FRESH_READ_CAP_MS = 3_000;

// A signed-in account's status as it is now, for a file that waits on it: a
// cached "in use" outlives the conversion it was about, and would send the
// file without Claude. Null when there is no answer in time, so the file never
// waits longer.
export async function readAiGiftNow(): Promise<AiGiftStatus | null> {
  let cap: ReturnType<typeof setTimeout> | undefined;
  const status = await Promise.race([
    getAiGift(),
    new Promise<null>((resolve) => {
      cap = setTimeout(() => resolve(null), FRESH_READ_CAP_MS);
    }),
  ]);
  clearTimeout(cap);
  return status;
}

// Shares that answer with every reader of a signed-in account's status. A read
// already under way started earlier, so it is dropped rather than left to put
// its older answer back. A failed read answers closed, so closed is not kept.
export async function keepAiGift(
  queryClient: QueryClient,
  status: AiGiftStatus | null
): Promise<void> {
  if (status == null || status.state === 'closed') return;
  const queryKey = [...AI_GIFT_QUERY_KEY, true];
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData(queryKey, status);
}

// The header's credits pill keeps this query fetched for a signed-in account
// on every page, so a reader below it follows that answer without sending a
// request of its own.
export function useAiGiftFromHeader(signedIn: boolean): AiGiftStatus | null {
  const { data } = useQuery({
    queryKey: [...AI_GIFT_QUERY_KEY, signedIn],
    queryFn: getAiGift,
    enabled: false,
  });
  return data ?? null;
}

import { useQuery } from '@tanstack/react-query';
import type { HeardAboutAnswersResponse } from '@server/types/ops/HeardAbout';

import { fetchOpsJson } from './fetchOpsJson';

const STALE_MS = 60_000;

export const useHeardAboutAnswers = () =>
  useQuery<HeardAboutAnswersResponse, Error>({
    queryKey: ['ops-heard-about'],
    queryFn: () =>
      fetchOpsJson<HeardAboutAnswersResponse>('/api/ops/growth/heard-about'),
    staleTime: STALE_MS,
    refetchOnWindowFocus: false,
  });

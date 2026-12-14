import { useEffect, useState } from 'react';

import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import { useUserLocals } from '../../../lib/hooks/useUserLocals';

export type HeardAboutAsk = 'pending' | 'ask' | 'skip';

export function useHeardAboutAsk(): HeardAboutAsk {
  const { data: userLocals, isLoading } = useUserLocals();
  const signedIn = userLocals?.user != null;
  const [answer, setAnswer] = useState<HeardAboutAsk>('pending');

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    get2ankiApi()
      .getHeardAboutAsk()
      .then(
        (ask) => {
          if (!cancelled) setAnswer(ask ? 'ask' : 'skip');
        },
        () => {
          if (!cancelled) setAnswer('skip');
        }
      );
    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  if (isLoading === true) return 'pending';
  if (!signedIn) return 'skip';
  return answer;
}

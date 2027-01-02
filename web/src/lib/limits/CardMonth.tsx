import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CARD_USAGE_QUERY_KEY } from '../hooks/useCardUsage';

// The allowance follows the server's UTC calendar, including for learners
// who reach their local month boundary a few hours earlier or later.
const CardMonth = createContext<Date | null>(null);
const LONGEST_TIMER_MS = 2_147_483_647;

export function nextCardReset(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export function formatCardReset(
  reset: Date,
  language: string,
  timeZone?: string
) {
  return reset.toLocaleString(language, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  });
}

export function useCardReset() {
  return useContext(CardMonth) ?? nextCardReset();
}

// One clock for the signed-in shell, even when both balance displays are hidden.
export function CardMonthProvider({
  children,
}: Readonly<{ children: ReactNode }>) {
  const client = useQueryClient();
  const [reset, setReset] = useState(() => nextCardReset());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const delay = reset.getTime() - Date.now();
      if (delay > 0) {
        timer = setTimeout(schedule, Math.min(delay, LONGEST_TIMER_MS));
        return;
      }
      // A read started before midnight can still be in flight at rollover.
      const filter = { queryKey: CARD_USAGE_QUERY_KEY };
      void client
        .cancelQueries(filter)
        .then(() => client.invalidateQueries(filter));
      setReset(nextCardReset());
    };
    schedule();
    return () => clearTimeout(timer);
  }, [client, reset]);
  return <CardMonth.Provider value={reset}>{children}</CardMonth.Provider>;
}

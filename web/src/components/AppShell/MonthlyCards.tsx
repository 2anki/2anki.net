import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import {
  CARD_USAGE_QUERY_KEY,
  type useCardUsage,
} from '../../lib/hooks/useCardUsage';
import styles from './AppShell.module.css';

type Usage = ReturnType<typeof useCardUsage>;

export function hasMonthlyCount(usage: Usage): usage is NonNullable<Usage> {
  return (
    usage != null &&
    !usage.loading &&
    !usage.unavailable &&
    !usage.unlimited &&
    usage.cards_limit > 0 &&
    usage.cards_used >= 0
  );
}

export function usageState(used: number, limit: number) {
  if (used >= limit) return 'limit';
  if (used >= limit * 0.8) return 'near';
  return 'room';
}

// The server counts calendar months in UTC. A tab can stay open past
// midnight, and a month can exceed the maximum delay for one timer.
const LONGEST_TIMER_MS = 2_147_483_647;

function nextReset() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

function useMonthlyReset() {
  const queryClient = useQueryClient();
  const [reset, setReset] = useState(nextReset);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const delay = reset.getTime() - Date.now();
      if (delay > 0) {
        timer = setTimeout(schedule, Math.min(delay, LONGEST_TIMER_MS));
        return;
      }
      setReset(nextReset());
      void queryClient.invalidateQueries(
        { queryKey: CARD_USAGE_QUERY_KEY },
        { cancelRefetch: false }
      );
    };
    schedule();
    return () => clearTimeout(timer);
  }, [queryClient, reset]);
  return reset;
}

export function MonthlyCards({
  used,
  limit,
}: Readonly<{ used: number; limit: number }>) {
  const { t } = useTranslation();
  const language = useAppLanguage();
  const state = usageState(used, limit);
  const remaining = Math.max(0, limit - used);
  const reset = useMonthlyReset();
  const date = reset.toLocaleString(language, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return (
    <div className={styles.monthlyCards} data-usage={state}>
      <div>
        <span className={styles.usageNumber}>{used}</span>
        <span> / {t('nav.cardsThisMonth', { limit })}</span>
      </div>
      <div aria-hidden="true" className={styles.planCardMeter}>
        <span
          className={styles.planCardMeterFill}
          style={{ width: Math.min(100, (used / limit) * 100) + '%' }}
        />
      </div>
      {state === 'near' && (
        <div className={styles.monthlyStatus}>
          <span>{t('chrome:planCard.left')}</span>{' '}
          <strong className={styles.usageNumber}>{remaining}</strong>
        </div>
      )}
      {state === 'limit' && (
        <div className={styles.monthlyStatus}>
          {t('chrome:planCard.reached')}
        </div>
      )}
      <time dateTime={reset.toISOString()} className={styles.monthlyReset}>
        {t('chrome:planCard.resets', { date })}
      </time>
    </div>
  );
}

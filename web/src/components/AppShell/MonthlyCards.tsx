import { useTranslation } from 'react-i18next';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import type { useCardUsage } from '../../lib/hooks/useCardUsage';
import { useCardReset, formatCardReset } from '../../lib/limits/CardMonth';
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

export function MonthlyCards({
  used,
  limit,
}: Readonly<{ used: number; limit: number }>) {
  const { t } = useTranslation();
  const language = useAppLanguage();
  const state = usageState(used, limit);
  const remaining = Math.max(0, limit - used);
  const reset = useCardReset();
  const date = formatCardReset(reset, language);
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

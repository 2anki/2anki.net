import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useAiCredits,
  type AiCreditsState,
} from '../../../lib/hooks/useAiCredits';
import { BuyCreditsButton } from '../../../components/BuyCreditsButton/BuyCreditsButton';
import {
  useGiftBalanceText,
  useSignedInGiftBalance,
} from '../../../components/AiGift/useAiGiftBalanceLine';
import { formatLongDate } from '../utils/formatLongDate';
import styles from '../AccountPage.module.css';

interface PlanLine {
  line: ReactNode;
  buy: boolean;
}

function usePlanLine(credits: AiCreditsState | null): PlanLine | null {
  const { t, i18n } = useTranslation('aicredits');

  if (credits == null) {
    return null;
  }

  // Bought credits with no plan pay for uploads ('ready'), or will once the
  // account's own running conversion ends ('converting'), so they read as
  // usable; fewer than one Claude call holds says so and offers a top-up.
  if (credits.boughtCredits === 'tooFew') {
    return {
      line: (
        <p className={styles.planMeta}>
          {t('left', { count: credits.credits })} {t('tooFewForUpload')}
        </p>
      ),
      buy: true,
    };
  }
  const boughtCreditsUsable =
    credits.boughtCredits === 'ready' || credits.boughtCredits === 'converting';
  if (!credits.usable && !boughtCreditsUsable) {
    if (credits.credits > 0 && credits.windowEnd != null) {
      const pausedThrough = formatLongDate(
        new Date(credits.windowEnd),
        i18n.language
      );
      return {
        line: (
          <p className={styles.planMeta}>
            {t('paused', { count: credits.credits, date: pausedThrough })}
          </p>
        ),
        buy: false,
      };
    }
    return null;
  }

  if (credits.credits <= 0) {
    return {
      line: <p className={styles.planMeta}>{t('planZero')}</p>,
      buy: true,
    };
  }

  // Only the calendar-month window ends on a UTC-midnight boundary, so format
  // that one in UTC to avoid a day-early reset west of UTC. The period and pass
  // windows carry the exact Stripe/pass timestamp, which is rendered in the
  // user's local time.
  const timeZone = credits.resets === 'month' ? 'UTC' : undefined;
  const validThrough =
    credits.windowEnd != null
      ? formatLongDate(new Date(credits.windowEnd), i18n.language, timeZone)
      : null;

  if (credits.used > 0) {
    return {
      line: (
        <p className={styles.planMeta}>
          <span className={styles.aiCreditsCount}>
            {t('usedThisPeriod', { count: credits.used })}
          </span>{' '}
          {validThrough != null
            ? t('remainingValid', {
                count: credits.credits,
                date: validThrough,
              })
            : t('remaining', { count: credits.credits })}
        </p>
      ),
      buy: false,
    };
  }

  return {
    line: (
      <p className={styles.planMeta}>
        <span className={styles.aiCreditsCount}>
          {validThrough != null
            ? t('planValid', {
                count: credits.credits,
                date: validThrough,
              })
            : t('plan', { count: credits.credits })}
        </span>
      </p>
    ),
    buy: true,
  };
}

export function AiCreditsAccountLine() {
  const credits = useAiCredits(true);
  const plan = usePlanLine(credits);
  const giftLine = useGiftBalanceText(
    useSignedInGiftBalance(true),
    plan != null
  );

  if (plan == null && giftLine == null) {
    return null;
  }

  return (
    <div className={styles.creditsRow}>
      <div>
        {plan?.line}
        {giftLine != null && <p className={styles.planMeta}>{giftLine}</p>}
      </div>
      {plan?.buy === true && (
        <span className={styles.creditsBuy}>
          <BuyCreditsButton source="credits_account" variant="secondary" />
        </span>
      )}
    </div>
  );
}

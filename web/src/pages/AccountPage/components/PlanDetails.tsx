import { useTranslation } from 'react-i18next';
import styles from '../AccountPage.module.css';
import { AiCreditsAccountLine } from './AiCreditsAccountLine';
import { formatPassEnd } from '../../../lib/checkout/formatPassEnd';
import type { CardUsageResponse } from '../../../lib/backend/getCardUsage';
import type { PlanName } from '../hooks/useSubscriptionStatus';

interface PlanDetailsProps {
  readonly plan: PlanName;
  readonly usage?: CardUsageResponse | null;
  readonly passExpiresAt?: string | null;
}

const PLAN_NAME: Record<Exclude<PlanName, 'free' | 'pastDue'>, string> = {
  pro: 'Pro',
  autoSync: 'Auto Sync',
  lifetime: 'Lifetime',
  dayPass: 'Day Pass',
  weekPass: 'Week Pass',
  semesterPass: 'Semester Pass',
};

const PLAN_META_KEY: Record<'pro' | 'autoSync' | 'lifetime', string> = {
  pro: 'planDetails.proMeta',
  autoSync: 'planDetails.autoSyncMeta',
  lifetime: 'planDetails.lifetimeMeta',
};

function isDatedPass(
  plan: PlanName
): plan is 'dayPass' | 'weekPass' | 'semesterPass' {
  return plan === 'dayPass' || plan === 'weekPass' || plan === 'semesterPass';
}

function MonthlyUsage({ usage }: { readonly usage: CardUsageResponse }) {
  const { t } = useTranslation();
  if (usage.unlimited || usage.cards_limit <= 0) return null;
  const fill = Math.min(
    100,
    Math.max(0, (usage.cards_used / usage.cards_limit) * 100)
  );
  return (
    <div className={styles.usage}>
      <p className={styles.planMeta}>
        <strong>{usage.cards_used}</strong> /{' '}
        {t('nav.cardsThisMonth', { limit: usage.cards_limit })}
      </p>
      <div className={styles.meter} aria-hidden="true">
        <span style={{ width: `${fill}%` }} />
      </div>
    </div>
  );
}

export function PlanDetails({ plan, passExpiresAt, usage }: PlanDetailsProps) {
  const { t, i18n } = useTranslation('account');
  const name =
    plan === 'free' || plan === 'pastDue'
      ? t(`planDetails.${plan}`)
      : PLAN_NAME[plan];

  const description = () => {
    if (plan === 'free') {
      return usage ? <MonthlyUsage usage={usage} /> : null;
    }
    if (plan === 'pastDue') return null;
    if (isDatedPass(plan)) {
      const date =
        passExpiresAt == null
          ? null
          : formatPassEnd(passExpiresAt, i18n.language);
      return (
        date && (
          <p className={styles.planMeta}>
            {t('planDetails.passEnds', { date })}
          </p>
        )
      );
    }
    return <p className={styles.planMeta}>{t(PLAN_META_KEY[plan])}</p>;
  };

  return (
    <div className={styles.section}>
      <div className={styles.planRow}>
        <div>
          <h3 className={styles.planTier}>{name}</h3>
          {description()}
        </div>
        {plan === 'free' && (
          <a href="/pricing/" className={styles.primaryButton}>
            {t('planDetails.seePlans')}
          </a>
        )}
      </div>
      <AiCreditsAccountLine />
    </div>
  );
}

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { track } from '../../lib/analytics/track';
import { useCardUsage } from '../../lib/hooks/useCardUsage';
import { useInViewOnce } from '../../lib/hooks/useInViewOnce';
import { useLapsedPayment } from '../../lib/hooks/useLapsedPayment';
import { isPayingUser } from '../NavigationBar/helpers/getPlanLabel';
import type { SidebarLocals } from './Sidebar';
import styles from './AppShell.module.css';

const NEAR_LIMIT_RATIO = 0.8;
const PRICING_FROM_SIDEBAR = '/pricing/?from=sidebar';

type UsageState = 'room' | 'near' | 'limit';

function usageState(used: number, limit: number): UsageState {
  if (used >= limit) return 'limit';
  if (used >= limit * NEAR_LIMIT_RATIO) return 'near';
  return 'room';
}

function meterPercent(used: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.max(0, (used / limit) * 100));
}

export function mayShowUpgradeCard(
  locals: SidebarLocals | undefined | null
): boolean {
  if (locals == null) return false;
  if (isPayingUser(locals)) return false;
  return locals.autoSyncActive !== true;
}

interface PlanCardBodyProps {
  used: number;
  limit: number;
  onNavigate?: () => void;
}

function PlanCardBody({
  used,
  limit,
  onNavigate,
}: Readonly<PlanCardBodyProps>) {
  const { t } = useTranslation();
  const props = { cards_used: used, cards_limit: limit };
  const ref = useInViewOnce<HTMLElement>(() =>
    track('sidebar_upgrade_shown', props)
  );
  const state = usageState(used, limit);

  const onUpgradeClick = () => {
    track('sidebar_upgrade_clicked', props);
    onNavigate?.();
  };

  return (
    <div className={styles.planCardSlot}>
      <section
        ref={ref}
        className={styles.planCard}
        aria-label={t('chrome:planCard.label')}
        data-usage={state}
      >
        <p className={styles.planCardName}>{t('chrome:planCard.freePlan')}</p>
        <p className={styles.planCardUsage}>
          <span className={styles.planCardUsageHero}>{used}</span>
          {' / '}
          {t('nav.cardsThisMonth', { limit })}
        </p>
        <div className={styles.planCardMeter} aria-hidden="true">
          <span
            className={styles.planCardMeterFill}
            style={{ width: `${meterPercent(used, limit)}%` }}
          />
        </div>
        <Link
          to={PRICING_FROM_SIDEBAR}
          onClick={onUpgradeClick}
          className={
            state === 'limit'
              ? `${styles.planCardUpgrade} ${styles.planCardUpgradeStrong}`
              : styles.planCardUpgrade
          }
        >
          {t('nav.accountMenu.upgrade')}
        </Link>
      </section>
    </div>
  );
}

interface SidebarPlanCardProps {
  locals: SidebarLocals | undefined | null;
  onNavigate?: () => void;
}

export function SidebarPlanCard({
  locals,
  onNavigate,
}: Readonly<SidebarPlanCardProps>) {
  const eligible = mayShowUpgradeCard(locals);
  const usage = useCardUsage(eligible);
  const lapsed = useLapsedPayment(locals, eligible);
  const lapsedOrChecking = lapsed.subscription != null || lapsed.checking;
  if (
    !eligible ||
    lapsedOrChecking ||
    usage == null ||
    usage.loading ||
    usage.unavailable ||
    usage.unlimited
  ) {
    return null;
  }
  return (
    <PlanCardBody
      used={usage.cards_used}
      limit={usage.cards_limit}
      onNavigate={onNavigate}
    />
  );
}

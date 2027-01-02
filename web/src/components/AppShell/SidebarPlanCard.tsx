import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { track } from '../../lib/analytics/track';
import { useCardUsage } from '../../lib/hooks/useCardUsage';
import { useInViewOnce } from '../../lib/hooks/useInViewOnce';
import { useLapsedPayment } from '../../lib/hooks/useLapsedPayment';
import { isPayingUser } from '../NavigationBar/helpers/getPlanLabel';
import type { SidebarLocals } from './Sidebar';
import { usageState, hasMonthlyCount, MonthlyCards } from './MonthlyCards';
import styles from './AppShell.module.css';

const PRICING_FROM_SIDEBAR = '/pricing/?from=sidebar';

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
        <MonthlyCards used={used} limit={limit} />
        <Link
          to={PRICING_FROM_SIDEBAR}
          onClick={onUpgradeClick}
          className={styles.planCardUpgrade}
        >
          {state === 'room'
            ? t('nav.accountMenu.upgrade')
            : t('chrome:planCard.upgradeUnlimited')}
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
  if (!eligible || lapsedOrChecking || !hasMonthlyCount(usage)) {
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

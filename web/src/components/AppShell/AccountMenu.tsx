import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useCardUsage } from '../../lib/hooks/useCardUsage';
import {
  useAiCredits,
  type AiCreditsState,
} from '../../lib/hooks/useAiCredits';
import { useDialogFocus } from '../../lib/hooks/useDialogFocus';
import {
  spentPlanCreditsKey,
  useGiftBalanceText,
  useSignedInGiftBalance,
  type ActiveGiftBalance,
} from '../AiGift/useAiGiftBalanceLine';
import { useLapsedPayment } from '../../lib/hooks/useLapsedPayment';
import { STRIPE_CUSTOMER_PORTAL_URL } from '../../lib/stripePortal';
import { track } from '../../lib/analytics/track';
import { formatLongDate } from '../../pages/AccountPage/utils/formatLongDate';
import { formatPassEnd } from '../../lib/checkout/formatPassEnd';
import {
  getDatedPassName,
  getPlanLabel,
  isPayingUser,
} from '../NavigationBar/helpers/getPlanLabel';
import { ThemeSwitcher } from '../ThemeSwitcher/ThemeSwitcher';
import { LanguagePicker } from '../LanguagePicker/LanguagePicker';
import type { SidebarLocals } from './Sidebar';
import CloseIcon from '../icons/CloseIcon';
import UserCircleIcon from '../icons/UserCircleIcon';
import ArrowRightOnRectangleIcon from '../icons/ArrowRightOnRectangleIcon';
import ChevronRightIcon from '../icons/ChevronRightIcon';
import ChatBubbleIcon from '../icons/ChatBubbleIcon';
import BookOpenIcon from '../icons/BookOpenIcon';
import DocumentIcon from '../icons/DocumentIcon';
import SettingsIcon from '../icons/SettingsIcon';
import { hasMonthlyCount, MonthlyCards } from './MonthlyCards';
import styles from './AppShell.module.css';

const LOW_CREDITS_THRESHOLD = 25;

function describeRing(ring: BalanceRing | null, t: TFunction): string | null {
  if (ring == null) return null;
  if (ring.kind === 'cards') {
    return t('nav.accountMenu.cardsLeft', {
      remaining: ring.remaining,
      limit: ring.total,
    });
  }
  return t('aicredits:left', { count: ring.remaining });
}

function showsAiCreditsLine(credits: AiCreditsState | null): boolean {
  if (credits == null) return false;
  if (credits.usable) return true;
  return credits.credits > 0 && credits.windowEnd != null;
}

function AiGiftBalanceLine({
  balance,
  afterPlanLine,
}: Readonly<{ balance: ActiveGiftBalance | null; afterPlanLine: boolean }>) {
  const line = useGiftBalanceText(balance, afterPlanLine);
  if (line == null) return null;
  return (
    <span
      className={
        afterPlanLine
          ? `${styles.identityUsage} ${styles.identityAiCredits} ${styles.identityAiGift}`
          : `${styles.identityUsage} ${styles.identityAiCredits}`
      }
    >
      {line}
    </span>
  );
}

function AiCreditsLine({
  credits,
  giftActive,
  onNavigate,
}: Readonly<{
  credits: AiCreditsState | null;
  giftActive: boolean;
  onNavigate: () => void;
}>) {
  const { t, i18n } = useTranslation('aicredits');

  if (credits == null) {
    return null;
  }

  if (!credits.usable) {
    if (credits.credits > 0 && credits.windowEnd != null) {
      const pausedThrough = formatLongDate(
        new Date(credits.windowEnd),
        i18n.language
      );
      return (
        <span
          className={`${styles.identityUsage} ${styles.identityUsageWarning} ${styles.identityAiCredits}`}
        >
          {t('paused', { count: credits.credits, date: pausedThrough })}
        </span>
      );
    }
    return null;
  }

  const low = credits.credits <= LOW_CREDITS_THRESHOLD;
  return (
    <span
      className={
        low
          ? `${styles.identityUsage} ${styles.identityUsageWarning} ${styles.identityAiCredits}`
          : `${styles.identityUsage} ${styles.identityAiCredits}`
      }
    >
      {credits.credits <= 0
        ? t(spentPlanCreditsKey(credits, giftActive))
        : t('left', { count: credits.credits })}
      {low && (
        <Link
          to="/account"
          onClick={() => {
            track('credits_sidebar_link_clicked');
            onNavigate();
          }}
          className={styles.identityUsageUpgrade}
        >
          {t('buyShort')}
        </Link>
      )}
    </span>
  );
}

function PassLinks({
  passExpiresAt,
  onNavigate,
}: Readonly<{
  passExpiresAt: string | null | undefined;
  onNavigate: () => void;
}>) {
  const { t, i18n } = useTranslation();
  const passEnd =
    passExpiresAt == null ? null : formatPassEnd(passExpiresAt, i18n.language);
  return (
    <>
      {passEnd != null && (
        <span className={styles.identityUsage}>
          {t('account:planDetails.passEnds', { date: passEnd })}
        </span>
      )}
      <Link to="/account" onClick={onNavigate} className={styles.accountAction}>
        {t('nav.accountMenu.yourPass')}
      </Link>
    </>
  );
}

function avatarInitial(email: string | null | undefined): string {
  const first = email?.trim().charAt(0);
  return first ? first.toUpperCase() : '?';
}

const LOW_BALANCE_RATIO = 0.2;
const RING_RADIUS = 17;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export interface BalanceRing {
  remaining: number;
  total: number;
  kind: 'cards' | 'aiCredits';
}

function clampFraction(remaining: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, remaining / total));
}

export function pickBalanceRing(
  usage: { cards_used: number; cards_limit: number } | null,
  credits: AiCreditsState | null
): BalanceRing | null {
  if (usage != null && usage.cards_limit > 0) {
    return {
      remaining: Math.max(0, usage.cards_limit - usage.cards_used),
      total: usage.cards_limit,
      kind: 'cards',
    };
  }
  if (credits?.usable) {
    const total =
      credits.allowance > 0
        ? credits.allowance
        : credits.used + credits.credits;
    if (total > 0) {
      return {
        remaining: Math.max(0, credits.credits),
        total,
        kind: 'aiCredits',
      };
    }
  }
  return null;
}

function AvatarRing({ ring }: Readonly<{ ring: BalanceRing }>) {
  const fraction = clampFraction(ring.remaining, ring.total);
  const low = fraction <= LOW_BALANCE_RATIO;
  return (
    <svg
      className={
        low ? `${styles.avatarRing} ${styles.avatarRingLow}` : styles.avatarRing
      }
      viewBox="0 0 40 40"
      aria-hidden="true"
      data-testid="avatar-balance-ring"
      data-kind={ring.kind}
      data-fraction={fraction.toFixed(2)}
      data-low={low ? 'true' : 'false'}
    >
      <circle
        className={styles.avatarRingTrack}
        cx="20"
        cy="20"
        r={RING_RADIUS}
      />
      <circle
        className={styles.avatarRingValue}
        cx="20"
        cy="20"
        r={RING_RADIUS}
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={RING_CIRCUMFERENCE * (1 - fraction)}
      />
    </svg>
  );
}

interface AccountMenuProps {
  email: string | null | undefined;
  locals: SidebarLocals | undefined | null;
  onLogOut: (event: React.MouseEvent<HTMLAnchorElement, MouseEvent>) => void;
}

export function AccountMenu({
  email,
  locals,
  onLogOut,
}: Readonly<AccountMenuProps>) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDialogElement>(null);
  const panelId = useId();
  const isLoggedIn = locals != null;
  const paying = isPayingUser(locals);
  const holdsDatedPass = getDatedPassName(locals) != null;
  const { subscription: lapsedSubscription, checking } = useLapsedPayment(
    locals,
    open
  );
  const pastDue = lapsedSubscription != null;
  const usage = useCardUsage(isLoggedIn && !paying);
  const planLabel =
    paying || holdsDatedPass
      ? getPlanLabel(locals)
      : t('account:planDetails.free');
  const showUpgrade =
    isLoggedIn &&
    !paying &&
    !holdsDatedPass &&
    !pastDue &&
    !checking &&
    !usage?.unlimited &&
    !usage?.unavailable &&
    !locals?.autoSyncActive;
  const credits = useAiCredits(isLoggedIn);
  const giftBalance = useSignedInGiftBalance(isLoggedIn);
  const showUsage = hasMonthlyCount(usage);
  const usageForRing = showUsage && usage ? usage : null;
  const ring = usage?.loading ? null : pickBalanceRing(usageForRing, credits);
  const ringDescription = describeRing(ring, t);

  const close = () => setOpen(false);

  useDialogFocus(panelRef, close, open);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open]);

  const lapsedSubscriptionId = lapsedSubscription?.id ?? null;
  const trackedLapsedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || lapsedSubscriptionId == null) return;
    if (trackedLapsedIdRef.current === lapsedSubscriptionId) return;
    trackedLapsedIdRef.current = lapsedSubscriptionId;
    track('subscription_past_due_shown', {
      subscription_id: lapsedSubscriptionId,
      surface: 'account_menu',
    });
  }, [open, lapsedSubscriptionId]);

  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!open) {
      event.currentTarget.focus({ preventScroll: true });
      track('account_menu_opened');
    }
    setOpen((value) => !value);
  };

  const onUpgradeClick = () => {
    track('upgrade_clicked', { source: 'avatar' });
    close();
  };

  const onUpdatePaymentClick = () => {
    track('subscription_manage_billing_clicked', {
      from: 'past_due',
      surface: 'account_menu',
    });
    close();
  };

  return (
    <div className={styles.accountMenu} ref={rootRef}>
      <button
        type="button"
        className={styles.avatarButton}
        aria-label={
          ringDescription
            ? `${t('nav.accountMenu.open')}. ${ringDescription}`
            : t('nav.accountMenu.open')
        }
        title={ringDescription ?? undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
      >
        <span className={styles.avatarFace} aria-hidden="true" data-hj-suppress>
          {ring && <AvatarRing ring={ring} />}
          <span className={styles.avatarInitial}>{avatarInitial(email)}</span>
        </span>
        <span className={styles.accountLabel} aria-hidden="true">
          {t('nav.account')}
        </span>
        <ChevronRightIcon
          width={15}
          height={15}
          className={styles.accountChevron}
        />
      </button>
      {open && (
        <dialog
          open
          id={panelId}
          ref={panelRef}
          aria-label={t('nav.accountMenu.open')}
          tabIndex={-1}
          className={styles.accountPanel}
        >
          <div className={styles.accountHeader}>
            <div className={styles.identity}>
              <span
                className={styles.identityEmail}
                title={email ?? undefined}
                data-hj-suppress
              >
                {email ?? t('nav.account')}
              </span>
              {!checking &&
                isLoggedIn &&
                (paying || pastDue || !usage?.unlimited) && (
                  <span className={styles.identityPlan}>
                    {pastDue ? t('account:planDetails.pastDue') : planLabel}
                  </span>
                )}
            </div>
            <button
              type="button"
              className={styles.closeDrawer}
              onClick={close}
              aria-label={t('chrome:nav.closeAccountMenu')}
            >
              <CloseIcon width={18} height={18} />
            </button>
          </div>
          <div className={styles.accountBalance}>
            {showUsage && usage && (
              <MonthlyCards used={usage.cards_used} limit={usage.cards_limit} />
            )}
            {usage?.unavailable && !paying && !pastDue && (
              <span className={styles.identityUsage}>
                {t('chrome:planCard.unavailable')}
              </span>
            )}
            {(paying || usage?.unlimited) && (
              <span className={styles.identityUsage}>
                {t('nav.accountMenu.cardsUnlimited')}
              </span>
            )}
            <AiCreditsLine
              credits={credits}
              giftActive={giftBalance != null}
              onNavigate={close}
            />
            <AiGiftBalanceLine
              balance={giftBalance}
              afterPlanLine={showsAiCreditsLine(credits)}
            />
            {pastDue && (
              <a
                href={STRIPE_CUSTOMER_PORTAL_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={onUpdatePaymentClick}
                className={styles.accountUpgrade}
              >
                {t('account:subscription.updatePayment')}
              </a>
            )}
            {showUpgrade && (
              <Link
                to="/pricing/?from=avatar"
                onClick={onUpgradeClick}
                className={styles.accountUpgrade}
              >
                {t('nav.accountMenu.upgrade')}
              </Link>
            )}
            {holdsDatedPass && (
              <PassLinks
                passExpiresAt={locals?.passExpiresAt}
                onNavigate={close}
              />
            )}
            {locals?.subscriber && !locals.patreon && !holdsDatedPass && (
              <Link
                to="/account"
                onClick={close}
                className={styles.accountAction}
              >
                {t('nav.accountMenu.manageSubscription')}
              </Link>
            )}
          </div>
          <div className={styles.accountGroup}>
            <Link to="/account" onClick={close} className={styles.accountRow}>
              <span className={styles.rowIcon} aria-hidden="true">
                <UserCircleIcon />
              </span>
              {t('nav.account')}
            </Link>
            <Link
              to="/card-options"
              onClick={close}
              className={styles.accountRow}
            >
              <span className={styles.rowIcon} aria-hidden="true">
                <SettingsIcon />
              </span>
              {t('nav.accountMenu.cardSettings')}
            </Link>
          </div>
          <div className={styles.accountPreferences}>
            <ThemeSwitcher />
            <LanguagePicker variant="menu" />
          </div>
          <div className={styles.accountGroup}>
            <Link
              to="/documentation/"
              onClick={close}
              className={styles.accountRow}
            >
              <span className={styles.rowIcon} aria-hidden="true">
                <BookOpenIcon />
              </span>
              {t('nav.docs')}
            </Link>
            <Link to="/whats-new" onClick={close} className={styles.accountRow}>
              <span className={styles.rowIcon} aria-hidden="true">
                <DocumentIcon />
              </span>
              {t('nav.whatsNew')}
            </Link>
            <Link to="/contact/" onClick={close} className={styles.accountRow}>
              <span className={styles.rowIcon} aria-hidden="true">
                <ChatBubbleIcon />
              </span>
              {t('nav.contact')}
            </Link>
          </div>
          <div className={styles.accountLegal}>
            <Link to="/about/" onClick={close} className={styles.accountRow}>
              {t('nav.about')}
            </Link>
            <Link
              to="/documentation/reference/terms"
              onClick={close}
              className={styles.accountRow}
            >
              {t('nav.terms')}
            </Link>
            <Link
              to="/documentation/reference/privacy"
              onClick={close}
              className={styles.accountRow}
            >
              {t('nav.privacy')}
            </Link>
          </div>
          <div className={styles.accountGroup}>
            <a
              className={styles.accountRow}
              href="/users/logout"
              onClick={(event) => {
                close();
                onLogOut(event);
              }}
            >
              <span className={styles.rowIcon} aria-hidden="true">
                <ArrowRightOnRectangleIcon />
              </span>
              {t('nav.logout')}
            </a>
          </div>
        </dialog>
      )}
    </div>
  );
}

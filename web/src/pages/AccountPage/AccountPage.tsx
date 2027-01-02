import { useEffect } from 'react';
import { Helmet } from 'react-helmet-async';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getPlanUnlock } from '../../lib/backend/getPlanUnlock';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../lib/hooks/useCardUsage';
import { useLapsedPayment } from '../../lib/hooks/useLapsedPayment';
import { AI_CREDITS_QUERY_KEY } from '../../lib/hooks/useAiCredits';
import { formatCreditPackExpiry } from '../../lib/credits/formatCreditPackExpiry';
import { Skeleton, SkeletonPage } from '../../components/Skeleton/Skeleton';
import { useSubscriptionStatus } from './hooks';
import {
  UserProfile,
  PlanDetails,
  ClaimSubscription,
  SubscriptionManagement,
  AccountDeletion,
  LogOutEverywhere,
} from './components';
import { LanguagePicker } from '../../components/LanguagePicker/LanguagePicker';
import {
  AiProviderPicker,
  aiProviderPickerShown,
} from './components/AiProviderPicker';
import { CookieSettings } from './components/CookieSettings';
import { SemesterRenewalBanner } from './components/SemesterRenewalBanner';
import sharedStyles from '../../styles/shared.module.css';
import styles from './AccountPage.module.css';

const VERIFY_ERROR_MESSAGE_KEYS = new Map([
  ['expired', 'account.verifyLinkExpired'],
]);

export default function AccountPage() {
  const { t } = useTranslation();
  const { t: tCredits, i18n } = useTranslation('aicredits');
  const { isLoading, data, refetch } = useUserLocals();
  const { plan, hasActivePlan, passExpiresAt } = useSubscriptionStatus(
    data?.locals,
    data?.autoSyncActive ?? false
  );
  const { subscription: lapsedSubscription, checking: checkingPlan } =
    useLapsedPayment(data?.locals);
  const displayPlan = lapsedSubscription == null ? plan : 'pastDue';
  const usage = useCardUsage(
    !checkingPlan && displayPlan === 'free' && data?.user?.id != null
  );
  const queryClient = useQueryClient();
  const renewalNeedsConfirmedEmail =
    data?.user?.email_verified === false &&
    data?.locals?.semesterRenewalNeedsConfirmedEmail === true;
  const { data: planUnlock } = useQuery({
    queryKey: ['planUnlock'],
    queryFn: getPlanUnlock,
    staleTime: 60_000,
    enabled: renewalNeedsConfirmedEmail,
  });
  const [searchParams, setSearchParams] = useSearchParams();
  const justSubscribed = searchParams.get('subscribed') === '1';
  const justVerified = searchParams.get('verified') === '1';
  const verifyError = searchParams.get('verify_error');
  const justChangedEmail = searchParams.get('email_changed') === '1';
  const justBoughtCredits = searchParams.get('credits') === 'added';

  useEffect(() => {
    if (justBoughtCredits) {
      queryClient.invalidateQueries({ queryKey: AI_CREDITS_QUERY_KEY });
    }
  }, [justBoughtCredits, queryClient]);

  const dismissParam = (key: string) => {
    const next = new URLSearchParams(searchParams);
    next.delete(key);
    setSearchParams(next, { replace: true });
  };

  if (isLoading) return <SkeletonPage rows={4} />;

  if (!data?.user?.email) {
    globalThis.location.href = '/login';
    return null;
  }

  const { user, locals } = data;
  const canClaimSubscription = !hasActivePlan;
  const notices = [
    { key: 'subscribed', text: justSubscribed && t('account.subscribed') },
    {
      key: 'credits',
      text:
        justBoughtCredits &&
        tCredits('confirmation', {
          date: formatCreditPackExpiry(i18n.language),
        }),
    },
    { key: 'verified', text: justVerified && t('account.emailVerified') },
    {
      key: 'verify_error',
      text:
        verifyError != null &&
        t(
          VERIFY_ERROR_MESSAGE_KEYS.get(verifyError) ??
            'account.verifyLinkFallback'
        ),
    },
    {
      key: 'email_changed',
      text: justChangedEmail && t('account.emailChanged'),
    },
  ];

  return (
    <div className={styles.account}>
      <Helmet>
        <title>{t('account.title')} | 2anki</title>
      </Helmet>
      <header className={styles.header}>
        <h1 className={sharedStyles.title}>{t('account.title')}</h1>
        <a href="mailto:support@2anki.net" className={styles.support}>
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinejoin="round"
          >
            <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
            <path d="m3 6 9 7 9-7" />
          </svg>
          support@2anki.net
        </a>
      </header>

      {notices.map(
        ({ key, text }) =>
          text && (
            <div
              key={key}
              className={
                key === 'verify_error'
                  ? styles.infoNotice
                  : styles.successNotice
              }
              role="status"
            >
              <p>{text}</p>
              <button
                type="button"
                className={sharedStyles.btnGhost}
                onClick={() => dismissParam(key)}
              >
                {t('account.dismiss')}
              </button>
            </div>
          )
      )}

      <UserProfile user={user} />

      <section aria-labelledby="account-plan">
        <h2 id="account-plan" className={styles.heading}>
          {t('account:sections.plan')}
        </h2>
        <div className={styles.group}>
          {checkingPlan ? (
            <section className={styles.section} aria-busy="true">
              <Skeleton width="40%" height="1.5rem" />
            </section>
          ) : (
            <PlanDetails
              plan={displayPlan}
              usage={
                usage && !usage.loading && !usage.unavailable ? usage : null
              }
              passExpiresAt={passExpiresAt}
            />
          )}

          {plan === 'semesterPass' && locals.semesterRenewalOpen === true && (
            <SemesterRenewalBanner
              passKind={locals.passKind}
              passExpiresAt={passExpiresAt}
              needsConfirmedEmail={
                locals.semesterRenewalNeedsConfirmedEmail === true
              }
              unlockNoticeShown={
                renewalNeedsConfirmedEmail && planUnlock?.locked === true
              }
            />
          )}

          {canClaimSubscription && <ClaimSubscription />}

          <SubscriptionManagement
            user={user}
            locals={locals}
            hasActivePlan={hasActivePlan}
            onRefetch={refetch}
          />
        </div>
      </section>

      <section aria-labelledby="account-preferences">
        <h2 id="account-preferences" className={styles.heading}>
          {t('account:sections.preferences')}
        </h2>
        <div className={styles.group}>
          <LanguagePicker variant="labeled" />
          <CookieSettings />
          {aiProviderPickerShown(data.aiProviders) && (
            <AiProviderPicker key={user.id} aiProviders={data.aiProviders} />
          )}
        </div>
      </section>

      <section aria-labelledby="account-security">
        <h2 id="account-security" className={styles.heading}>
          {t('account:sections.security')}
        </h2>
        <div className={styles.group}>
          <LogOutEverywhere />
          <AccountDeletion />
        </div>
      </section>
    </div>
  );
}

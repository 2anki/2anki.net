import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getPlanUnlock } from '../../lib/backend/getPlanUnlock';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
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

  return (
    <div className={styles.page}>
      <header className={sharedStyles.pageHeader}>
        <h1 className={sharedStyles.title}>{t('account.title')}</h1>
      </header>

      {justSubscribed && (
        <div
          className={sharedStyles.alertSuccess}
          role="status"
          aria-live="polite"
        >
          <p>
            <strong>{t('account.subscribed')}</strong>
          </p>
          <button
            type="button"
            className={sharedStyles.btnGhost}
            onClick={() => dismissParam('subscribed')}
          >
            {t('account.dismiss')}
          </button>
        </div>
      )}

      {justBoughtCredits && (
        <div
          className={sharedStyles.alertSuccess}
          role="status"
          aria-live="polite"
        >
          <p>
            {tCredits('confirmation', {
              date: formatCreditPackExpiry(i18n.language),
            })}
          </p>
          <button
            type="button"
            className={sharedStyles.btnGhost}
            onClick={() => dismissParam('credits')}
          >
            {t('account.dismiss')}
          </button>
        </div>
      )}

      {justVerified && (
        <div
          className={sharedStyles.alertSuccess}
          role="status"
          aria-live="polite"
        >
          <p>{t('account.emailVerified')}</p>
          <button
            type="button"
            className={sharedStyles.btnGhost}
            onClick={() => dismissParam('verified')}
          >
            {t('account.dismiss')}
          </button>
        </div>
      )}

      {verifyError != null && (
        <div
          className={sharedStyles.alertInfo}
          role="status"
          aria-live="polite"
        >
          <p>
            {t(
              VERIFY_ERROR_MESSAGE_KEYS.get(verifyError) ??
                'account.verifyLinkFallback'
            )}
          </p>
          <button
            type="button"
            className={sharedStyles.btnGhost}
            onClick={() => dismissParam('verify_error')}
          >
            {t('account.dismiss')}
          </button>
        </div>
      )}

      {justChangedEmail && (
        <div
          className={sharedStyles.alertSuccess}
          role="status"
          aria-live="polite"
        >
          <p>{t('account.emailChanged')}</p>
          <button
            type="button"
            className={sharedStyles.btnGhost}
            onClick={() => dismissParam('email_changed')}
          >
            {t('account.dismiss')}
          </button>
        </div>
      )}

      <UserProfile user={user} />

      <section className={styles.section}>
        <LanguagePicker variant="labeled" />
      </section>

      <section className={styles.section}>
        <CookieSettings />
      </section>

      {aiProviderPickerShown(data.aiProviders) && (
        <section className={styles.section}>
          <AiProviderPicker aiProviders={data.aiProviders} />
        </section>
      )}

      {checkingPlan ? (
        <section className={styles.section} aria-busy="true">
          <Skeleton width="40%" height="1.5rem" />
        </section>
      ) : (
        <PlanDetails
          plan={lapsedSubscription == null ? plan : 'pastDue'}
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

      <LogOutEverywhere />

      <AccountDeletion />

      <footer className={styles.pageFooter}>
        <a href="mailto:support@2anki.net" className={styles.footerLink}>
          support@2anki.net
        </a>
      </footer>
    </div>
  );
}

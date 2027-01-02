import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../../lib/backend/api';
import { track } from '../../../lib/analytics/track';
import styles from '../AccountPage.module.css';
import ChevronRightIcon from '../../../components/icons/ChevronRightIcon';

type Status = 'idle' | 'loading' | 'success' | 'error';

interface ClaimSubscriptionProps {
  // 'mismatch' renders the form open with no collapse toggle — used inside the
  // subscription section when the account is marked subscriber but live Stripe
  // has no matching subscription, the state where the claim IS the repair.
  variant?: 'collapsed' | 'mismatch';
}

export function ClaimSubscription({
  variant = 'collapsed',
}: Readonly<ClaimSubscriptionProps>) {
  const { t } = useTranslation('account');
  const [expanded, setExpanded] = useState(variant === 'mismatch');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [errorMessage, setErrorMessage] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (status === 'loading') return;
    setStatus('loading');
    setErrorMessage('');
    track('subscription_claim_requested', { variant });

    const res = await post('/api/subscriptions/claim', { email }).catch(
      () => null
    );

    if (res?.ok) {
      setStatus('success');
    } else {
      setStatus('error');
      const body = (await res?.json().catch(() => null)) as
        | { message?: string }
        | null
        | undefined;
      setErrorMessage(body?.message ?? t('claimSubscription.error'));
    }
  };

  return (
    <div className={variant === 'mismatch' ? undefined : styles.claim}>
      {variant !== 'mismatch' && (
        <button
          type="button"
          className={styles.disclosure}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {t('claimSubscription.paidDifferentEmail')}
          <ChevronRightIcon width={18} height={18} />
        </button>
      )}

      {expanded && (
        <div className={styles.claimBody}>
          {status === 'success' ? (
            <output>{t('claimSubscription.sent')}</output>
          ) : (
            <>
              {variant !== 'mismatch' && (
                <p className={styles.rowDescription}>
                  {t('claimSubscription.description')}
                </p>
              )}
              <form onSubmit={handleSubmit} className={styles.claimForm}>
                <label>
                  {t('claimSubscription.emailLabel')}
                  <input
                    type="email"
                    value={email}
                    data-hj-suppress
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    disabled={status === 'loading'}
                    autoComplete="email"
                  />
                </label>
                <button
                  type="submit"
                  className={styles.primaryButton}
                  disabled={status === 'loading' || !email}
                >
                  {status === 'loading'
                    ? t('claimSubscription.sending')
                    : t('claimSubscription.sendConfirmation')}
                </button>
                {status === 'error' && (
                  <p
                    role="alert"
                    className={styles.helpDanger}
                    data-hj-suppress
                  >
                    {errorMessage}
                  </p>
                )}
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}

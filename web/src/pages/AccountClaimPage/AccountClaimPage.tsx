import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { post } from '../../lib/backend/api';
import { stripUrlParam } from '../../lib/stripUrlParam';
import { SkeletonPage } from '../../components/Skeleton/Skeleton';
import { NoReferrer } from '../../components/NoReferrer/NoReferrer';
import sharedStyles from '../../styles/shared.module.css';
import {
  CLAIM_SIGN_IN_PATH,
  forgetHeldClaim,
  holdClaimForSignIn,
  readHeldClaim,
} from './heldClaim';

type State =
  | 'loading'
  | 'success'
  | 'expired'
  | 'reopen_email'
  | 'already_claimed'
  | 'active_sub'
  | 'unauthenticated'
  | 'error'
  | 'pass_success'
  | 'pass_already_claimed'
  | 'pass_expired';

interface PassResult {
  passKind: string;
  expiresAt: string;
}

const isServerFailure = (status: number) => status >= 500;

function ClaimConfirmation() {
  const { t, i18n } = useTranslation(['accountx', 'account', 'common']);
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [claim] = useState(() => {
    const addressToken = searchParams.get('token');
    if (addressToken != null && addressToken !== '') {
      return {
        token: addressToken,
        isPassClaim: searchParams.get('kind') === 'pass',
      };
    }
    return readHeldClaim();
  });
  const token = claim?.token ?? '';
  const isPassClaim = claim?.isPassClaim === true;
  const [state, setState] = useState<State>('loading');
  const [passResult, setPassResult] = useState<PassResult | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) {
      setState('reopen_email');
      return;
    }
    stripUrlParam('token');
    forgetHeldClaim();

    const redirectToLogin = () => {
      holdClaimForSignIn({ token, isPassClaim });
      navigate(CLAIM_SIGN_IN_PATH, { replace: true });
    };

    if (isPassClaim) {
      post('/api/passes/claim/confirm', { token })
        .then(async (res) => {
          if (res.status === 401) {
            redirectToLogin();
            return;
          }
          if (isServerFailure(res.status)) {
            setState('error');
            return;
          }
          const body = (await res.json().catch(() => ({}))) as {
            passKind?: string;
            expiresAt?: string;
            reason?: string;
          };
          if (res.ok && body.passKind != null && body.expiresAt != null) {
            setPassResult({
              passKind: body.passKind,
              expiresAt: body.expiresAt,
            });
            setState('pass_success');
            return;
          }
          if (body.reason === 'already_claimed') {
            setState('pass_already_claimed');
          } else if (body.reason === 'pass_expired') {
            setState('pass_expired');
          } else {
            setState('expired');
          }
        })
        .catch(() => setState('error'));
      return;
    }

    post('/api/subscriptions/claim/confirm', { token })
      .then(async (res) => {
        if (res.status === 401) {
          redirectToLogin();
          return;
        }
        if (res.ok) {
          setState('success');
          return;
        }
        if (isServerFailure(res.status)) {
          setState('error');
          return;
        }
        const body = (await res.json().catch(() => ({}))) as {
          message?: string;
        };
        const msg = body.message ?? '';
        if (msg.includes('already used')) {
          setState('already_claimed');
        } else if (msg.includes('active subscription')) {
          setState('active_sub');
        } else {
          setState('expired');
        }
      })
      .catch(() => setState('error'));
  }, [token, isPassClaim, attempt, navigate]);

  const retryConfirm = () => {
    setState('loading');
    setAttempt((previous) => previous + 1);
  };

  if (state === 'loading') return <SkeletonPage rows={2} />;

  // VOICE date shape for English is "3 August 2026" (day first), which is
  // en-GB ordering; other locales keep their native order.
  const formatExpiry = (iso: string) =>
    new Date(iso).toLocaleDateString(
      i18n.language.startsWith('en') ? 'en-GB' : i18n.language,
      { day: 'numeric', month: 'long', year: 'numeric' }
    );

  return (
    <div className={sharedStyles.pageNarrow}>
      <div className={sharedStyles.card}>
        {state === 'success' && (
          <>
            <h1 className={sharedStyles.title}>{t('claim.successTitle')}</h1>
            <p>{t('claim.successBody')}</p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
        {state === 'pass_success' && passResult && (
          <>
            <h1 className={sharedStyles.title}>
              {t('claim.passSuccessTitle')}
            </h1>
            <p>
              {t('claim.passSuccessBody', {
                passKind: passResult.passKind,
                expiry: formatExpiry(passResult.expiresAt),
              })}
            </p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
        {state === 'pass_already_claimed' && (
          <>
            <h1 className={sharedStyles.title}>
              {t('claim.passAlreadyClaimedTitle')}
            </h1>
            <p>{t('claim.passAlreadyClaimedBody')}</p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
        {state === 'pass_expired' && (
          <>
            <h1 className={sharedStyles.title}>
              {t('claim.passExpiredTitle')}
            </h1>
            <p>{t('claim.passExpiredBody')}</p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
        {state === 'error' && (
          <>
            <h1 className={sharedStyles.title}>
              {t('account:claimSubscription.error')}
            </h1>
            <button
              type="button"
              className={sharedStyles.btnPrimary}
              onClick={retryConfirm}
            >
              {t('common:upload.form.tryAgain')}
            </button>
          </>
        )}
        {state === 'expired' && (
          <>
            <h1 className={sharedStyles.title}>{t('claim.expiredTitle')}</h1>
            <p>{t('claim.expiredBody')}</p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
        {state === 'reopen_email' && (
          <>
            <h1 className={sharedStyles.title}>{t('claim.reopenTitle')}</h1>
            <p>{t('claim.reopenBody')}</p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
        {state === 'already_claimed' && (
          <>
            <h1 className={sharedStyles.title}>
              {t('claim.alreadyUsedTitle')}
            </h1>
            <p>{t('claim.alreadyUsedBody')}</p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
        {state === 'active_sub' && (
          <>
            <h1 className={sharedStyles.title}>{t('claim.activeSubTitle')}</h1>
            <p>{t('claim.activeSubBody')}</p>
            <a href="/account" className={sharedStyles.btnPrimary}>
              {t('claim.goToAccount')}
            </a>
          </>
        )}
      </div>
    </div>
  );
}

export default function AccountClaimPage() {
  return (
    <>
      <NoReferrer />
      <ClaimConfirmation />
    </>
  );
}

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { post } from '../../lib/backend/api';
import { track } from '../../lib/analytics/track';
import { stripUrlParam } from '../../lib/stripUrlParam';
import { SkeletonPage } from '../../components/Skeleton/Skeleton';
import { NoIndex } from '../../components/NoIndex/NoIndex';
import { NoReferrer } from '../../components/NoReferrer/NoReferrer';
import sharedStyles from '../../styles/shared.module.css';

type State =
  | 'loading'
  | 'success'
  | 'invalid'
  | 'taken'
  | 'reopenEmail'
  | 'error';

const isServerFailure = (status: number) => status >= 500;

function EmailChangeConfirmation() {
  const { t } = useTranslation(['accountx', 'account', 'common']);
  const [searchParams] = useSearchParams();
  const [token] = useState(() => searchParams.get('token') ?? '');
  const [state, setState] = useState<State>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) {
      setState('reopenEmail');
      return;
    }
    stripUrlParam('token');

    post('/api/users/email-change/confirm', { token })
      .then(async (res) => {
        if (res.ok) {
          track('email_change_confirmed');
          setState('success');
          return;
        }
        if (isServerFailure(res.status)) {
          setState('error');
          return;
        }
        const body = (await res.json().catch(() => ({}))) as {
          reason?: string;
        };
        setState(body.reason === 'email_taken' ? 'taken' : 'invalid');
      })
      .catch(() => setState('error'));
  }, [token, attempt]);

  if (state === 'loading') return <SkeletonPage rows={2} />;

  if (state === 'error') {
    const retryConfirm = () => {
      setState('loading');
      setAttempt((previous) => previous + 1);
    };
    return (
      <div className={sharedStyles.pageNarrow}>
        <div className={sharedStyles.card}>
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
        </div>
      </div>
    );
  }

  const copy = {
    success: {
      title: t('emailChangeConfirm.successTitle'),
      body: t('emailChangeConfirm.successBody'),
    },
    taken: {
      title: t('emailChangeConfirm.takenTitle'),
      body: t('emailChangeConfirm.takenBody'),
    },
    invalid: {
      title: t('emailChangeConfirm.invalidTitle'),
      body: t('emailChangeConfirm.invalidBody'),
    },
    reopenEmail: {
      title: t('emailChangeConfirm.reopenTitle'),
      body: t('emailChangeConfirm.reopenBody'),
    },
  }[state];
  const accountHref =
    state === 'success' ? '/account?email_changed=1' : '/account';

  return (
    <div className={sharedStyles.pageNarrow}>
      <div className={sharedStyles.card}>
        <h1 className={sharedStyles.title}>{copy.title}</h1>
        <p>{copy.body}</p>
        <a href={accountHref} className={sharedStyles.btnPrimary}>
          {t('claim.goToAccount')}
        </a>
      </div>
    </div>
  );
}

export default function AccountEmailChangePage() {
  return (
    <>
      <NoIndex />
      <NoReferrer />
      <EmailChangeConfirmation />
    </>
  );
}

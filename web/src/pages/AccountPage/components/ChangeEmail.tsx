import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { post } from '../../../lib/backend/api';
import { track } from '../../../lib/analytics/track';
import { useUserLocals } from '../../../lib/hooks/useUserLocals';
import styles from '../AccountPage.module.css';

type Status = 'idle' | 'loading' | 'error';

export function ChangeEmail() {
  const { t } = useTranslation('accountx');
  const { data, refetch } = useUserLocals();
  const pending = data?.pending_email_change ?? null;

  const [expanded, setExpanded] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);

  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const wasEditing = useRef(false);

  useEffect(() => {
    if (expanded) {
      wasEditing.current = true;
      input.current?.focus();
    } else if (wasEditing.current) {
      wasEditing.current = false;
      toggle.current?.focus();
    }
  }, [expanded]);

  const resetForm = () => {
    setPassword('');
    setNewEmail('');
    setStatus('idle');
    setErrorMessage('');
    setNeedsPassword(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (status === 'loading') return;
    setStatus('loading');
    setErrorMessage('');
    setNeedsPassword(false);

    const res = await post('/api/users/email-change/request', {
      new_email: newEmail,
      password,
    }).catch(() => null);

    if (res?.ok) {
      track('email_change_requested');
      resetForm();
      setExpanded(false);
      await refetch();
      return;
    }

    const body = (await res?.json().catch(() => null)) as
      | null
      | undefined
      | {
          message?: string;
          reason?: string;
        };
    setNeedsPassword(body?.reason === 'set_password_first');
    setStatus('error');
    setErrorMessage(body?.message ?? t('emailChange.errorGeneric'));
  };

  const handleCancel = async () => {
    setStatus('loading');
    const result = await post('/api/users/email-change/cancel', {}).catch(
      () => null
    );
    if (!result?.ok) {
      setStatus('error');
      setErrorMessage(t('emailChange.errorGeneric'));
      return;
    }
    resetForm();
    await refetch();
  };

  const busy = status === 'loading';
  const edit = () => {
    resetForm();
    setExpanded(true);
  };

  if (pending && !expanded) {
    return (
      <div className={styles.editEmail}>
        <div role="status">
          <p className={styles.rowTitle}>{t('emailChange.pendingTitle')}</p>
          <p className={styles.rowDescription} data-hj-suppress>
            {t('emailChange.pendingBody', { email: pending.new_email })}
          </p>
        </div>
        {status === 'error' && (
          <p role="alert" className={styles.helpDanger}>
            {errorMessage}
          </p>
        )}
        <div className={styles.buttonRow}>
          <button
            type="button"
            ref={toggle}
            className={styles.neutralButton}
            onClick={edit}
            disabled={busy}
          >
            {t('emailChange.useDifferent')}
          </button>
          <button
            type="button"
            className={styles.ghostButton}
            onClick={handleCancel}
            disabled={busy}
          >
            {t('emailChange.cancelChange')}
          </button>
        </div>
      </div>
    );
  }

  if (!expanded) {
    return (
      <button
        ref={toggle}
        type="button"
        className={styles.neutralButton}
        aria-expanded={false}
        onClick={edit}
      >
        {t('emailChange.toggle')}
      </button>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className={styles.editEmail}
      aria-label={t('emailChange.toggle')}
    >
      <p className={styles.rowDescription}>{t('emailChange.description')}</p>
      <div className={styles.fields}>
        <label>
          {t('emailChange.newEmailLabel')}
          <input
            ref={input}
            type="email"
            data-hj-suppress
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder={t('emailChange.newEmailPlaceholder')}
            required
            disabled={busy}
            autoComplete="email"
          />
        </label>
        <label>
          {t('emailChange.passwordLabel')}
          <input
            type="password"
            data-hj-suppress
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            disabled={busy}
            autoComplete="current-password"
          />
        </label>
      </div>

      {status === 'error' && (
        <p role="alert" className={styles.helpDanger} data-hj-suppress>
          {errorMessage}
          {needsPassword && (
            <>
              {' '}
              <a href="/forgot">{t('emailChange.setPasswordLink')}</a>
            </>
          )}
        </p>
      )}

      <div className={styles.buttonRow}>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={busy || !newEmail || !password}
        >
          {busy ? t('emailChange.sending') : t('emailChange.submit')}
        </button>
        <button
          type="button"
          className={styles.ghostButton}
          disabled={busy}
          onClick={() => {
            setExpanded(false);
            resetForm();
          }}
        >
          {t('emailChange.cancel')}
        </button>
      </div>
    </form>
  );
}

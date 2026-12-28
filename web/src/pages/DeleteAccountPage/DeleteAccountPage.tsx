import React from 'react';
import { useTranslation } from 'react-i18next';

import { forgetPendingUpload } from '../../lib/upload/pendingUpload';
import { forgetHeldFiles } from '../../lib/upload/heldFile';
import { forgetLastDeck } from '../../lib/upload/lastDeck';
import { redirectToFrontPage } from '../../lib/redirects';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import type {
  DeleteAccountProof,
  DeleteAccountProofMethod,
} from '../../lib/backend/Backend';
import styles from '../AccountPage/AccountPage.module.css';
import sharedStyles from '../../styles/shared.module.css';

interface Prop {
  setError: ErrorHandlerType;
}

type CodeState = 'idle' | 'sending' | 'sent';

interface RefusalBody {
  code?: unknown;
  message?: unknown;
}

const SIX_DIGITS = /^\d{6}$/;

const fieldColumn = {
  display: 'flex',
  flexDirection: 'column' as const,
  gap: '0.5rem',
};

const alertText = {
  margin: 0,
  color: 'var(--color-danger)',
  fontSize: 'var(--text-sm)',
};

const readRefusal = async (response: Response): Promise<RefusalBody> => {
  const body = await response.json().catch(() => null);
  return body != null && typeof body === 'object' ? (body as RefusalBody) : {};
};

export function DeleteAccountPage({ setError }: Readonly<Prop>) {
  const { t } = useTranslation('accountx');
  const [count, setCount] = React.useState(0);
  const [isDeleting, setIsDeleting] = React.useState(false);
  const [method, setMethod] =
    React.useState<DeleteAccountProofMethod>('password');
  const [password, setPassword] = React.useState('');
  const [code, setCode] = React.useState('');
  const [codeState, setCodeState] = React.useState<CodeState>('idle');
  const [proofError, setProofError] = React.useState('');
  const [proofRejected, setProofRejected] = React.useState(false);
  const errorId = React.useId();
  const passwordInput = React.useRef<HTMLInputElement>(null);
  const codeInput = React.useRef<HTMLInputElement>(null);
  const sendCodeButton = React.useRef<HTMLButtonElement>(null);
  const focusCodeOnceSent = React.useRef(false);

  React.useEffect(() => {
    let active = true;
    get2ankiApi()
      .getDeleteAccountProofMethod()
      .then((found) => {
        if (active && found === 'email_code') {
          setMethod(found);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const asksForProof = count > 0;

  React.useEffect(() => {
    if (!asksForProof) {
      return;
    }
    if (method === 'password') {
      passwordInput.current?.focus();
    } else if (!focusCodeOnceSent.current) {
      sendCodeButton.current?.focus();
    }
  }, [asksForProof, method]);

  React.useEffect(() => {
    if (focusCodeOnceSent.current && codeState === 'sent') {
      focusCodeOnceSent.current = false;
      codeInput.current?.focus();
    }
  }, [method, codeState]);

  const showError = (message: string, rejectsTheValue: boolean) => {
    setProofError(message);
    setProofRejected(rejectsTheValue);
  };
  const clearError = () => showError('', false);
  const fieldErrorProps =
    proofError !== '' && proofRejected
      ? { 'aria-describedby': errorId, 'aria-invalid': true }
      : {};
  const proofReady =
    method === 'password' ? password.length > 0 : SIX_DIGITS.test(code.trim());
  const deleteButtonText = asksForProof
    ? t('deleteAccount.confirmDelete')
    : t('deleteAccount.delete');

  const proofRefusal = (status: number, body: RefusalBody): string | null => {
    if (status === 429) {
      return t('deleteAccount.tooManyTries');
    }
    if (body.code === 'reauth_failed') {
      return method === 'password'
        ? t('deleteAccount.wrongPassword')
        : t('deleteAccount.wrongCode');
    }
    if (body.code === 'reauth_required') {
      return t('deleteAccount.proofMissing');
    }
    return null;
  };

  const sendCode = async () => {
    const codeWasSent = codeState === 'sent';
    setCodeState('sending');
    clearError();
    const response = await get2ankiApi()
      .requestDeleteAccountCode()
      .catch(() => null);
    if (response?.ok) {
      focusCodeOnceSent.current = true;
      setMethod('email_code');
      setCodeState('sent');
      return;
    }
    setCodeState(codeWasSent ? 'sent' : 'idle');
    showError(await codeRefusal(response), false);
  };

  const codeRefusal = async (response: Response | null): Promise<string> => {
    if (response?.status === 429) {
      return t('deleteAccount.tooManyCodes');
    }
    if (
      response != null &&
      (await readRefusal(response)).code === 'email_unreachable'
    ) {
      return t('deleteAccount.emailUnreachable');
    }
    return t('deleteAccount.codeFailed');
  };

  const handleDelete = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!asksForProof) {
      setCount(1);
      return;
    }

    const proof: DeleteAccountProof =
      method === 'password' ? { password } : { code: code.trim() };
    setIsDeleting(true);
    clearError();
    try {
      const response = await get2ankiApi().deleteAccount(proof);
      if (!response.ok) {
        const body = await readRefusal(response);
        const refusal = proofRefusal(response.status, body);
        if (refusal != null) {
          showError(refusal, body.code === 'reauth_failed');
          setIsDeleting(false);
          return;
        }
        throw new Error(
          typeof body.message === 'string'
            ? body.message
            : 'Failed to delete account'
        );
      }
      localStorage.clear();
      sessionStorage.clear();
      await forgetPendingUpload();
      await forgetHeldFiles();
      await forgetLastDeck();
      redirectToFrontPage();
    } catch (error) {
      setError(error);
      setIsDeleting(false);
    }
  };

  const sendCodeText = () => {
    if (codeState === 'sending') {
      return t('deleteAccount.sendingCode');
    }
    return codeState === 'sent'
      ? t('deleteAccount.resendCode')
      : t('deleteAccount.sendCode');
  };

  return (
    <div className={styles.page}>
      <header className={sharedStyles.pageHeader}>
        <h1 className={sharedStyles.title}>{t('deleteAccount.title')}</h1>
        <p className={sharedStyles.subtitle}>{t('deleteAccount.subtitle')}</p>
      </header>
      <form className={styles.mainCard} onSubmit={handleDelete}>
        <p
          className={`${sharedStyles.smallDescription} ${sharedStyles.marginBottomLg}`}
        >
          {t('deleteAccount.confirmQuestion')}
        </p>

        {asksForProof && (
          <div
            className={sharedStyles.marginBottomLg}
            style={{ ...fieldColumn, gap: '0.75rem' }}
          >
            {method === 'password' ? (
              <>
                <label style={fieldColumn}>
                  <span className={sharedStyles.fieldLabel}>
                    {t('deleteAccount.passwordLabel')}
                  </span>
                  <input
                    ref={passwordInput}
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    required
                    disabled={isDeleting}
                    {...fieldErrorProps}
                  />
                </label>
                <button
                  type="button"
                  className={sharedStyles.btnGhost}
                  onClick={sendCode}
                  disabled={isDeleting || codeState === 'sending'}
                  style={{
                    alignSelf: 'flex-start',
                    padding: 0,
                    minHeight: '44px',
                  }}
                >
                  {codeState === 'sending'
                    ? t('deleteAccount.sendingCode')
                    : t('deleteAccount.useCodeInstead')}
                </button>
              </>
            ) : (
              <>
                <p
                  className={sharedStyles.smallDescription}
                  style={{ margin: 0 }}
                >
                  {t('deleteAccount.codeIntro')}
                </p>
                <button
                  ref={sendCodeButton}
                  type="button"
                  className={styles.secondaryButton}
                  onClick={sendCode}
                  disabled={isDeleting || codeState === 'sending'}
                  style={{ alignSelf: 'flex-start' }}
                >
                  {sendCodeText()}
                </button>
                {codeState === 'sent' && (
                  <p
                    role="status"
                    className={sharedStyles.smallDescription}
                    style={{ margin: 0 }}
                  >
                    {t('deleteAccount.codeSent')}
                  </p>
                )}
                <label style={fieldColumn}>
                  <span className={sharedStyles.fieldLabel}>
                    {t('deleteAccount.codeLabel')}
                  </span>
                  <input
                    ref={codeInput}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    required
                    disabled={isDeleting}
                    {...fieldErrorProps}
                  />
                </label>
              </>
            )}
            {proofError !== '' && (
              <p id={errorId} role="alert" style={alertText}>
                {proofError}
              </p>
            )}
          </div>
        )}

        {isDeleting && (
          <div className={sharedStyles.infoBox} role="status">
            {t('deleteAccount.deleting')}
          </div>
        )}

        <button
          className={styles.dangerButton}
          type="submit"
          disabled={isDeleting || (asksForProof && !proofReady)}
        >
          {isDeleting ? t('deleteAccount.deletingShort') : deleteButtonText}
        </button>
        <p
          className={`${sharedStyles.smallDescription} ${sharedStyles.marginTopLg}`}
        >
          {t('deleteAccount.disconnectPrefix')}
          <a
            href="https://www.notion.so/help/add-and-manage-integrations-with-the-api"
            target="_blank"
            rel="noreferrer"
          >
            {t('deleteAccount.disconnectLink')}
          </a>
          .
        </p>
      </form>
    </div>
  );
}

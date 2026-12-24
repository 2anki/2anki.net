import { FormEventHandler, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import TopMessage from '../../../../components/TopMessage/TopMessage';
import CheckYourEmail from '../../../../components/CheckYourEmail/CheckYourEmail';
import { isValidCredentials } from './helpers/isValidCredentials';
import { useHandleLoginSubmit } from './helpers/useHandleLoginSubmit';
import { getVisibleText } from '../../../../lib/text/getVisibleText';
import { STRIPE_CUSTOMER_PORTAL_URL } from '../../../../lib/stripePortal';
import { WithGoogleLink } from '../../../../components/forms/WithGoogleLink';
import { InAppBrowserNotice } from '../../../../components/InAppBrowserNotice/InAppBrowserNotice';
import { GoogleUnavailableNotice } from '../../../../components/GoogleUnavailableNotice/GoogleUnavailableNotice';
import { WithNotionLink } from '../../../../components/forms/WithNotionLink';
import { WithAppleLink } from '../../../../components/forms/WithAppleLink';
import { WithMicrosoftLink } from '../../../../components/forms/WithMicrosoftLink';
import { get2ankiApi } from '../../../../lib/backend/get2ankiApi';
import { sanitizeRelativeRedirect } from '../../../../lib/auth/sanitizeRelativeRedirect';
import { isValidEmailShape } from '../../../../lib/email/isValidEmailShape';
import styles from '../../../../styles/auth.module.css';
import pageStyles from '../../../../components/AuthPageBackground/authForm.module.css';

type LoginStep = 'email' | 'password' | 'check-email';

function buildRegisterHref(searchParams: URLSearchParams): string {
  if (searchParams.get('error') === 'upload_limit_exceeded') {
    return '/register?redirect=/pricing';
  }
  const redirect = sanitizeRelativeRedirect(searchParams.get('redirect'));
  if (redirect == null) {
    return '/register';
  }
  return `/register?redirect=${encodeURIComponent(redirect)}`;
}

function LoginForm() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<LoginStep>('email');
  const [magicLinkLoading, setMagicLinkLoading] = useState(false);
  const { email, password, loading, onSubmit, setEmail, setPassword } =
    useHandleLoginSubmit((e) => setError((e as Error).message));

  const handlePasswordSubmit: FormEventHandler<HTMLFormElement> = (event) => {
    if (isValidCredentials(email, password)) {
      setError(null);
      onSubmit(event);
      return;
    }
    event.preventDefault();
  };

  const registerHref = buildRegisterHref(searchParams);
  const pageRedirect = sanitizeRelativeRedirect(searchParams.get('redirect'));

  const requestLoginLink = () =>
    get2ankiApi().requestMagicLink(email, 'login', pageRedirect);

  const handleSendMagicLink = async () => {
    if (!isValidEmailShape(email)) {
      setError(t('auth.register.errorInvalidEmail'));
      return;
    }
    setMagicLinkLoading(true);
    setError(null);
    try {
      const response = await requestLoginLink();
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          body?.code === 'invalid_email'
            ? t('auth.register.errorInvalidEmail')
            : t('auth.login.magicLinkError')
        );
        return;
      }
      if (body?.suppressed) {
        setError(t('auth.login.magicLinkSuppressed'));
        return;
      }
      setStep('check-email');
    } catch {
      setError(t('auth.login.magicLinkError'));
    } finally {
      setMagicLinkLoading(false);
    }
  };

  // The check-email screen shows its own resend error only when the resend
  // rejects, so a link the server could not send has to throw here.
  const handleResendMagicLink = async () => {
    const response = await requestLoginLink();
    if (!response.ok) {
      throw new Error('magic link not sent');
    }
  };

  const handleRetryMagicLink = () => {
    setStep('email');
  };

  if (step === 'check-email') {
    return (
      <CheckYourEmail
        email={email}
        onRetry={handleRetryMagicLink}
        purpose="login"
        onResend={handleResendMagicLink}
      />
    );
  }

  const isEmailStep = step === 'email';

  return (
    <div className={pageStyles.form}>
      <TopMessage />
      <h1 className={pageStyles.title}>{t('auth.login.title')}</h1>
      <p className={pageStyles.subhead}>{t('auth.login.subtitle')}</p>
      {isEmailStep ? (
        <>
          <div className={styles.field}>
            <label htmlFor="email">
              <span>{t('auth.common.email')}</span>
              <input
                id="email"
                name="email"
                min="3"
                max="255"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setError(null);
                }}
                onBlur={(event) => {
                  if (event.target.value.includes('@')) {
                    localStorage.setItem('email', event.target.value);
                  }
                }}
                type="email"
                autoComplete="email"
                inputMode="email"
                required
              />
            </label>
            <p className={styles.helpMuted}>{t('auth.login.magicLinkHelp')}</p>
          </div>
          <div className={styles.field}>
            <button
              type="button"
              className={`${styles.submitButton} ${styles.submitButtonLegible}`}
              disabled={email.length === 0 || magicLinkLoading}
              onClick={handleSendMagicLink}
              aria-describedby={error ? 'login-error' : undefined}
            >
              {magicLinkLoading
                ? t('auth.login.sending')
                : t('auth.login.emailLink')}
            </button>
            {error && (
              <p id="login-error" role="alert" className={styles.helpDanger}>
                {error}
              </p>
            )}
          </div>
          <p className={styles.footerText}>
            <a
              href="#password"
              onClick={(e) => {
                e.preventDefault();
                setError(null);
                setStep('password');
              }}
            >
              {t('auth.login.usePassword')}
            </a>
          </p>
          <p className={styles.footerText}>
            <a rel="noreferrer" href="/forgot">
              {t('auth.login.forgotPassword')}
            </a>
          </p>
          <div className={styles.divider}>
            <span className={styles.dividerLabel}>
              {t('auth.login.orUseProvider')}
            </span>
          </div>
          <InAppBrowserNotice surface="login" />
          <GoogleUnavailableNotice
            kind="signIn"
            emailLinkLabel={t('auth.login.emailLink')}
          />
          <div className={pageStyles.providers}>
            <WithGoogleLink
              variant="card"
              text={getVisibleText('navigation.login.google')}
              redirect={pageRedirect}
            />
            <WithNotionLink
              variant="card"
              text="Continue with Notion"
              redirect={pageRedirect}
            />
            <WithMicrosoftLink
              variant="card"
              text={getVisibleText('navigation.login.microsoft')}
              redirect={pageRedirect}
            />
            <WithAppleLink
              variant="card"
              text="Sign in with Apple"
              redirect={pageRedirect}
            />
          </div>
        </>
      ) : (
        <form onSubmit={handlePasswordSubmit}>
          <div className={styles.field}>
            <label htmlFor="email">
              <span>{t('auth.common.email')}</span>
              <input
                id="email"
                name="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value.trim());
                  setError(null);
                }}
                onBlur={(event) => {
                  if (event.target.value.includes('@')) {
                    localStorage.setItem('email', event.target.value);
                  }
                }}
                type="text"
                autoCapitalize="none"
                spellCheck={false}
                autoComplete="email"
                inputMode="email"
                required
                autoFocus={!isValidEmailShape(email)}
              />
            </label>
            <p className={styles.helpMuted}>
              <a
                href="#change"
                onClick={(e) => {
                  e.preventDefault();
                  setError(null);
                  setStep('email');
                }}
              >
                {t('auth.login.change')}
              </a>
            </p>
          </div>
          <div className={styles.field}>
            <label htmlFor="password">
              <span>{t('auth.common.password')}</span>
              <input
                id="password"
                name="password"
                min="8"
                max="255"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                type="password"
                autoComplete="current-password"
                placeholder={t('auth.common.password')}
                autoFocus={isValidEmailShape(email)}
              />
            </label>
          </div>
          <div className={styles.field}>
            <button
              type="submit"
              className={styles.submitButton}
              disabled={!isValidCredentials(email, password) || loading}
              aria-describedby={error ? 'login-error' : undefined}
            >
              {loading ? t('auth.login.loggingIn') : t('auth.login.logIn')}
            </button>
            {error && (
              <p id="login-error" role="alert" className={styles.helpDanger}>
                {error}
              </p>
            )}
          </div>
          <p className={styles.footerText}>
            <a rel="noreferrer" href="/forgot">
              {t('auth.login.forgotPassword')}
            </a>
          </p>
          <p className={styles.footerText}>
            <a
              href="#magic-link"
              onClick={(e) => {
                e.preventDefault();
                handleSendMagicLink();
              }}
            >
              {magicLinkLoading
                ? t('auth.login.sending')
                : t('auth.login.sendLinkInstead')}
            </a>
          </p>
        </form>
      )}
      <p className={styles.footerText}>
        {t('auth.login.noAccount')}{' '}
        <a rel="noreferrer" href={registerHref}>
          {t('auth.login.signUpFree')}
        </a>
      </p>
      <p className={styles.footerText}>
        {t('auth.login.manageSubscriptionHint')}{' '}
        <a rel="noreferrer" href={STRIPE_CUSTOMER_PORTAL_URL}>
          {t('auth.login.manageSubscriptionLink')}
        </a>
      </p>
    </div>
  );
}

export default LoginForm;

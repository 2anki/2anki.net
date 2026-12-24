import {
  KeyboardEvent,
  SyntheticEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import TopMessage from '../TopMessage/TopMessage';
import { ErrorHandlerType } from '../errors/helpers/getErrorMessage';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import { WithGoogleLink } from './WithGoogleLink';
import { InAppBrowserNotice } from '../InAppBrowserNotice/InAppBrowserNotice';
import { GoogleUnavailableNotice } from '../GoogleUnavailableNotice/GoogleUnavailableNotice';
import { WithNotionLink } from './WithNotionLink';
import { WithAppleLink } from './WithAppleLink';
import { WithMicrosoftLink } from './WithMicrosoftLink';
import { getVisibleText } from '../../lib/text/getVisibleText';
import { sanitizeRelativeRedirect } from '../../lib/auth/sanitizeRelativeRedirect';
import { markConnectorReturn } from '../../lib/auth/markConnectorReturn';
import { readSignupOrigin } from '../../lib/signupOrigin';
import { fireSignupConversion } from '../../lib/analytics/googleAds';
import { track } from '../../lib/analytics/track';
import { forgetGiftSignupOrigin } from '../../lib/aiGift/giftSignupOrigin';
import { isValidEmailShape } from '../../lib/email/isValidEmailShape';
import {
  UserNotice,
  isIntentionalBackendNotice,
} from '../../lib/errors/UserNotice';
import { FREE_MONTHLY_CARDS } from '../../pages/LimitPage/LimitWall';
import styles from '../../styles/auth.module.css';
import pageStyles from '../AuthPageBackground/authForm.module.css';

interface Props {
  readonly setErrorMessage: ErrorHandlerType;
  readonly redirect?: string | null;
  readonly variant?: 'page' | 'inline';
  readonly eventOrigin?: string;
}

const MIN_PASSWORD_LENGTH = 8;
const SIGNUP_FLAG_KEY = 'signup_completed_tracked';
const REGISTER_ATTEMPTS = 2;
const RETRY_DELAY_MS = 500;
const CAUSE_MAX_LENGTH = 120;

type SignupFailureReason =
  | 'account_exists'
  | 'invalid_email'
  | 'validation'
  | 'rate_limited'
  | 'server'
  | 'network'
  | 'other';

function isAccountExistsFailure(message: unknown): boolean {
  return typeof message === 'string' && message.includes('already exists');
}

function isInvalidEmailFailure(code: unknown): boolean {
  return code === 'invalid_email';
}

function classifySignupFailure(
  status: number,
  backendMessage: string | null,
  backendCode: unknown
): SignupFailureReason {
  if (isAccountExistsFailure(backendMessage)) return 'account_exists';
  if (isInvalidEmailFailure(backendCode)) return 'invalid_email';
  if (status === 400 || status === 422) return 'validation';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  return 'other';
}

function loginHref(redirect?: string | null): string {
  if (redirect == null) return '/login';
  return `/login?redirect=${encodeURIComponent(redirect)}`;
}

function thrownCause(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, CAUSE_MAX_LENGTH);
}

interface RegisterAttempt {
  readonly res: Response;
  readonly attempts: number;
}

async function registerWithRetry(
  email: string,
  password: string,
  signupOrigin: string | null
): Promise<RegisterAttempt> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= REGISTER_ATTEMPTS; attempt += 1) {
    try {
      const res = await get2ankiApi().register(
        '',
        email,
        password,
        signupOrigin
      );
      return { res, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt < REGISTER_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
    }
  }
  throw lastError;
}

function RegisterForm({
  setErrorMessage,
  redirect,
  variant = 'page',
  eventOrigin,
}: Props) {
  const { t } = useTranslation();
  const { t: tPage } = useTranslation('authPage');
  const originProps = eventOrigin == null ? {} : { signup_origin: eventOrigin };
  const inline = variant === 'inline';
  const Fields = inline ? 'div' : 'form';
  const [email, setEmail] = useState(localStorage.getItem('email') || '');
  const [tos, setTos] = useState(false);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [accountExists, setAccountExists] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const signupOrigin = useMemo(
    () =>
      readSignupOrigin(
        globalThis.location?.search ?? '',
        globalThis.sessionStorage ?? null
      ),
    []
  );
  const signupStartedRef = useRef(false);

  const markSignupStarted = () => {
    if (signupStartedRef.current) return;
    signupStartedRef.current = true;
    track('signup_started', { method: 'email', ...originProps });
  };

  useEffect(() => {
    if (inline) return;
    markSignupStarted();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inline]);

  const passwordTouched = password.length > 0;
  const passwordMeetsMinimum = password.length >= MIN_PASSWORD_LENGTH;

  const isValid = () =>
    tos &&
    email.length > 0 &&
    email.length < 256 &&
    passwordMeetsMinimum &&
    password.length < 256;

  const submitOnEnter = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) {
      return;
    }
    event.preventDefault();
    if (isValid() && !loading) {
      void handleSubmit(event);
    }
  };

  const handleSubmit = async (event: SyntheticEvent) => {
    event.preventDefault();
    if (!isValidEmailShape(email)) {
      track('signup_failed', {
        ...originProps,
        method: 'email',
        reason: 'invalid_email',
        attempts: 0,
      });
      setEmailInvalid(true);
      return;
    }
    setLoading(true);
    setAccountExists(false);
    setConnectionFailed(false);

    try {
      const { res, attempts } = await registerWithRetry(
        email,
        password,
        signupOrigin
      );
      if (res.status === 200) {
        track('signup_completed', { method: 'email', ...originProps });
        if (eventOrigin != null) forgetGiftSignupOrigin();
        fireSignupConversion();
        globalThis.sessionStorage?.setItem(SIGNUP_FLAG_KEY, '1');
        globalThis.location.href =
          markConnectorReturn(sanitizeRelativeRedirect(redirect)) ?? '/upload/';
      } else {
        const body = await res.json().catch(() => null);
        const backendMessage =
          typeof body?.message === 'string' ? body.message : null;
        track('signup_failed', {
          ...originProps,
          method: 'email',
          status: res.status,
          reason: classifySignupFailure(res.status, backendMessage, body?.code),
          attempts,
        });
        if (isInvalidEmailFailure(body?.code)) {
          setEmailInvalid(true);
          setLoading(false);
          return;
        }
        if (isAccountExistsFailure(backendMessage)) {
          if (email.includes('@')) {
            localStorage.setItem('email', email);
          }
          setAccountExists(true);
          setLoading(false);
          return;
        }
        if (
          backendMessage != null &&
          isIntentionalBackendNotice(backendMessage)
        ) {
          setErrorMessage(new UserNotice(backendMessage));
          setLoading(false);
          return;
        }
        setErrorMessage(backendMessage ?? t('auth.register.errorGeneric'));
        setLoading(false);
      }
    } catch (error) {
      console.error('Register submit failed', error);
      track('signup_failed', {
        ...originProps,
        method: 'email',
        reason: 'network',
        cause: thrownCause(error),
        attempts: REGISTER_ATTEMPTS,
      });
      setConnectionFailed(true);
      setLoading(false);
    }
  };

  const passwordHelpClass = (() => {
    if (passwordTouched) {
      return passwordMeetsMinimum ? styles.helpSuccess : styles.helpDanger;
    }
    return styles.helpMuted;
  })();

  const passwordHelpText = passwordMeetsMinimum
    ? t('auth.common.passwordHelpGood')
    : t('auth.common.passwordHelpMin');

  const body = (
    <>
      {!inline && <TopMessage />}
      {accountExists && (
        <div className={styles.recovery} role="alert">
          <p>{t('auth.register.accountExists')}</p>
          <div className={styles.recoveryActions}>
            <Link to={loginHref(redirect)}>{t('auth.register.logIn')}</Link>
            <Link to="/forgot">{t('auth.register.resetPassword')}</Link>
          </div>
        </div>
      )}
      {connectionFailed && (
        <div className={styles.recovery} role="alert">
          <p>{t('auth.register.errorNetwork')}</p>
          <div className={styles.recoveryActions}>
            <Link to={loginHref(redirect)}>{t('auth.register.logIn')}</Link>
          </div>
        </div>
      )}
      {!inline && (
        <>
          <h1 className={pageStyles.title}>{t('auth.register.title')}</h1>
          <p className={pageStyles.subhead}>
            <Trans
              t={tPage}
              i18nKey="register.subhead"
              values={{ monthly: FREE_MONTHLY_CARDS }}
              components={{ num: <span className={pageStyles.mono} /> }}
            />
          </p>
        </>
      )}
      <InAppBrowserNotice surface="register" />
      <GoogleUnavailableNotice
        kind="signUp"
        emailLinkLabel={t('auth.login.emailLink')}
      />
      <div className={inline ? styles.oauthGrid : pageStyles.providers}>
        <WithGoogleLink
          variant="card"
          text={getVisibleText('navigation.register.google')}
          onSelect={() =>
            track('signup_started', { method: 'google', ...originProps })
          }
          redirect={redirect}
        />
        <WithNotionLink
          variant="card"
          text="Continue with Notion"
          onSelect={() =>
            track('signup_started', { method: 'notion', ...originProps })
          }
          redirect={redirect}
        />
        <WithMicrosoftLink
          variant="card"
          text={getVisibleText('navigation.register.microsoft')}
          onSelect={() =>
            track('signup_started', { method: 'microsoft', ...originProps })
          }
          redirect={redirect}
        />
        <WithAppleLink
          variant="card"
          text="Sign in with Apple"
          onSelect={() =>
            track('signup_started', { method: 'apple', ...originProps })
          }
          redirect={redirect}
        />
      </div>
      <div className={styles.divider}>
        <span className={styles.dividerLabel}>
          {t('auth.register.orSignUpEmail')}
        </span>
      </div>
      <Fields
        onSubmit={inline ? undefined : handleSubmit}
        onFocus={markSignupStarted}
        onKeyDown={inline ? submitOnEnter : undefined}
      >
        <div className={styles.field}>
          <label htmlFor="email">
            <span>{t('auth.common.email')}</span>
            <input
              id="email"
              min="3"
              max="255"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setEmailInvalid(false);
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
              name="email"
              aria-invalid={emailInvalid ? true : undefined}
              aria-describedby={emailInvalid ? 'email-error' : undefined}
            />
          </label>
          {emailInvalid && (
            <p id="email-error" className={styles.helpDanger} role="alert">
              {t('auth.register.errorInvalidEmail')}
            </p>
          )}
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
              autoComplete="new-password"
              placeholder={t('auth.common.password')}
              aria-describedby="password-help"
            />
          </label>
          <p id="password-help" className={passwordHelpClass}>
            {passwordHelpText}
          </p>
        </div>
        <div className={styles.field}>
          <label htmlFor="tos" className={styles.checkbox}>
            <input
              id="tos"
              name="tos"
              required
              type="checkbox"
              checked={tos}
              onChange={(event) => setTos(event.target.checked)}
            />
            <span>
              {t('auth.register.tosPrefix')}
              <a
                rel="noreferrer"
                target="_blank"
                href="https://alemayhu.notion.site/Terms-of-services-931865161517453b99fb6495e400061d"
              >
                {t('auth.register.tosTerms')}
              </a>
              {t('auth.register.tosMiddle')}
              <a
                rel="noreferrer"
                target="_blank"
                href="https://alemayhu.notion.site/Privacy-38c6e8238ac04ea9b2485bf488909fd0"
              >
                {t('auth.register.tosPrivacy')}
              </a>
              .
            </span>
          </label>
        </div>
        <div className={styles.field}>
          <button
            type={inline ? 'button' : 'submit'}
            onClick={inline ? handleSubmit : undefined}
            className={styles.submitButton}
            disabled={!isValid() || loading}
          >
            {loading ? t('auth.register.creating') : t('auth.register.create')}
          </button>
        </div>
      </Fields>
      <p className={styles.footerText}>
        {t('auth.register.loginQuestion')}{' '}
        <a rel="noreferrer" href={loginHref(redirect)}>
          {t('auth.register.logIn')}
        </a>
      </p>
    </>
  );

  if (inline) {
    return body;
  }

  return <div className={pageStyles.form}>{body}</div>;
}

export default RegisterForm;

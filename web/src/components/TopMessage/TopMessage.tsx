import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import useQuery from '../../lib/hooks/useQuery';
import styles from '../../styles/shared.module.css';

const ERROR_MESSAGE_KEYS = new Map([
  ['google_signin_failed', 'auth.topMessage.googleFailed'],
  ['microsoft_signin_failed', 'auth.topMessage.microsoftFailed'],
  ['notion_cancelled', 'auth.topMessage.notionCancelled'],
  ['google_signin_expired', 'auth.topMessage.googleExpired'],
  ['microsoft_signin_expired', 'auth.topMessage.microsoftExpired'],
  ['notion_signin_expired', 'auth.topMessage.notionExpired'],
  ['notion_email_unverified', 'auth.topMessage.notionEmailUnverified'],
]);

const VERIFY_ERROR_MESSAGE_KEYS = new Map([
  ['expired', 'auth.topMessage.verifyLinkExpired'],
]);

const EMAIL_INVALID_PROVIDERS = new Map([
  ['google_email_invalid', 'Google'],
  ['microsoft_email_invalid', 'Microsoft'],
  ['apple_email_invalid', 'Apple'],
  ['notion_email_invalid', 'Notion'],
]);

function TopMessage() {
  const { t } = useTranslation();
  const query = useQuery();
  const errorCode = query.get('error');
  const verified = query.get('verified');
  const verifyError = query.get('verify_error');

  if (verified === '1') {
    return (
      <output className={styles.alertSuccess}>
        <p>{t('auth.topMessage.emailVerified')}</p>
      </output>
    );
  }

  if (verifyError != null) {
    return (
      <div className={styles.alertInfo}>
        <p>
          {t(
            VERIFY_ERROR_MESSAGE_KEYS.get(verifyError) ??
              'auth.topMessage.verifyLinkFallback'
          )}
        </p>
      </div>
    );
  }

  if (errorCode === 'upload_limit_exceeded') {
    return (
      <div className={styles.alertDanger}>
        <p>
          {t('auth.topMessage.limitPrefix')}
          <Link to="/pricing/">{t('auth.topMessage.upgrade')}</Link>
          {t('auth.topMessage.limitSuffix')}
        </p>
      </div>
    );
  }
  const emailInvalidProvider =
    errorCode == null ? undefined : EMAIL_INVALID_PROVIDERS.get(errorCode);
  if (emailInvalidProvider != null) {
    return (
      <div className={styles.alertDanger}>
        <p>
          {t('auth.topMessage.providerEmailInvalid', {
            provider: emailInvalidProvider,
          })}
        </p>
      </div>
    );
  }
  if (errorCode) {
    return (
      <div className={styles.alertDanger}>
        <p>
          {t(
            ERROR_MESSAGE_KEYS.get(errorCode) ??
              'auth.topMessage.signInFallback'
          )}
        </p>
      </div>
    );
  }

  return null;
}

export default TopMessage;

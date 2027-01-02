import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CONSENT_CHANGE_EVENT,
  getEffectiveConsent,
  setConsent,
  type ConsentChoice,
} from '../../../lib/consent/consent';
import CheckIcon from '../../../components/icons/CheckIcon';
import pickerStyles from '../../../components/LanguagePicker/LanguagePicker.module.css';
import styles from './PreferenceChoices.module.css';

/** The place to change the cookie choice later, for every region. */
export function CookieSettings() {
  const { t } = useTranslation('consent');
  const [choice, setChoice] = useState<ConsentChoice>(() =>
    getEffectiveConsent()
  );

  useEffect(() => {
    const refresh = () => setChoice(getEffectiveConsent());
    globalThis.addEventListener(CONSENT_CHANGE_EVENT, refresh);
    return () => globalThis.removeEventListener(CONSENT_CHANGE_EVENT, refresh);
  }, []);

  return (
    <div className={pickerStyles.labeledRow}>
      <div>
        <h3 className={pickerStyles.rowLabel}>{t('settingsTitle')}</h3>
        <p className={pickerStyles.rowDescription}>
          {t('settingsDescription')}
        </p>
        <p className={styles.status} role="status">
          {choice === 'granted' ? t('statusGranted') : t('statusDenied')}
        </p>
      </div>
      <div
        className={styles.actions}
        role="group"
        aria-label={t('settingsTitle')}
      >
        <button
          type="button"
          className={styles.button}
          aria-pressed={choice === 'granted'}
          onClick={() => setConsent('granted')}
        >
          {choice === 'granted' && <CheckIcon width={16} height={16} />}
          {t('allow')}
        </button>
        <button
          type="button"
          className={styles.button}
          aria-pressed={choice === 'denied'}
          onClick={() => setConsent('denied')}
        >
          {choice === 'denied' && <CheckIcon width={16} height={16} />}
          {t('onlyNecessary')}
        </button>
      </div>
    </div>
  );
}

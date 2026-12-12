import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '../../lib/i18n';
import styles from '../../styles/shared.module.css';

const SUPPORT_ADDRESS = 'support@2anki.net';

function recipientLanguage(
  value: string | null
): SupportedLanguage | undefined {
  return SUPPORTED_LANGUAGES.find((language) => language === value);
}

function UnsubscribedPage() {
  const [params] = useSearchParams();
  const language = recipientLanguage(params.get('lang'));
  const { t } = useTranslation('unsubscribe', { lng: language });
  const state = params.get('link') === 'invalid' ? 'invalid' : 'done';

  return (
    <div
      lang={language}
      className={`${styles.pageNarrow} ${styles.textCenter}`}
    >
      <Helmet>
        <title>{t(`${state}.pageTitle`)}</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <div className={styles.emptyState}>
        <h1 className={styles.title}>{t(`${state}.title`)}</h1>
        <p className={styles.secondaryText}>{t(`${state}.body`)}</p>
        <p>
          {state === 'invalid' ? (
            <a
              href={`mailto:${SUPPORT_ADDRESS}`}
              className={`${styles.btnPrimary} ${styles.btnInline}`}
            >
              {t('invalid.cta')}
            </a>
          ) : (
            <a href="/" className={`${styles.btnPrimary} ${styles.btnInline}`}>
              {t('done.cta')}
            </a>
          )}
        </p>
      </div>
    </div>
  );
}

export default UnsubscribedPage;

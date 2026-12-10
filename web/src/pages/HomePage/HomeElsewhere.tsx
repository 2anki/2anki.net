import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { track } from '../../lib/analytics/track';
import styles from './HomePage.module.css';

const CONNECTOR_URL = 'https://2anki.net/mcp';

function CopyConnectorUrl() {
  const { t } = useTranslation('homepage');
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(CONNECTOR_URL);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className={styles.connectorField}>
      <label htmlFor="home-connector-url" className={styles.fieldLabel}>
        {t('elsewhere.connectorUrl')}
      </label>
      <div className={styles.connectorRow}>
        <input
          id="home-connector-url"
          type="text"
          readOnly
          value={CONNECTOR_URL}
          className={styles.connectorInput}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => void copy()}
        >
          {copied ? t('elsewhere.copied') : t('elsewhere.copy')}
        </button>
      </div>
      <span aria-live="polite" className={styles.srOnly}>
        {copied ? t('elsewhere.copied') : ''}
      </span>
    </div>
  );
}

export function HomeElsewhere() {
  const { t } = useTranslation('homepage');
  return (
    <section className={styles.section} aria-labelledby="home-elsewhere-title">
      <div className={styles.container}>
        <h2 id="home-elsewhere-title" className={styles.sectionTitle}>
          {t('elsewhere.heading')}
        </h2>
        <div className={styles.elsewhere}>
          <div className={styles.elsewhereBlock}>
            <h3 className={styles.blockTitle}>{t('elsewhere.appTitle')}</h3>
            <p className={styles.blockBody}>{t('elsewhere.appBody')}</p>
            <Link
              to="/app/"
              className={styles.textLink}
              onClick={() =>
                track('home_native_app_link_clicked', { placement: 'hero' })
              }
            >
              {t('elsewhere.appLink')}
            </Link>
          </div>
          <div className={styles.elsewhereBlock}>
            <h3 className={styles.blockTitle}>
              {t('elsewhere.connectorTitle')}
            </h3>
            <p className={styles.blockBody}>{t('elsewhere.connectorBody')}</p>
            <CopyConnectorUrl />
            <a
              href="/documentation/start-here/use-in-claude"
              className={styles.textLink}
            >
              {t('elsewhere.connectorLink')}
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}

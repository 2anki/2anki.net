import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { track } from '../../lib/analytics/track';
import type { IosAppLinkPlacement } from '../../components/IosAppLink/IosAppLink';
import styles from './HomePage.module.css';

const CONNECTOR_URL = 'https://2anki.net/mcp';
const COPY_STATUS_RESET_MS = 2500;
const APP_LINK_PLACEMENT: IosAppLinkPlacement = 'home_elsewhere';

type CopyStatus = 'idle' | 'copied' | 'failed';

function CopyConnectorUrl() {
  const { t } = useTranslation('homepage');
  const [status, setStatus] = useState<CopyStatus>('idle');

  useEffect(() => {
    if (status !== 'copied') return;
    const timer = globalThis.setTimeout(
      () => setStatus('idle'),
      COPY_STATUS_RESET_MS
    );
    return () => globalThis.clearTimeout(timer);
  }, [status]);

  const copy = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(CONNECTOR_URL);
      setStatus('copied');
    } catch {
      setStatus('failed');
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
          {status === 'copied' ? t('elsewhere.copied') : t('elsewhere.copy')}
        </button>
      </div>
      <p
        aria-live="polite"
        className={status === 'failed' ? styles.fieldNote : styles.srOnly}
      >
        {status === 'copied' && t('elsewhere.copied')}
        {status === 'failed' && t('elsewhere.copyFailed')}
      </p>
    </div>
  );
}

export function HomeElsewhere() {
  const { t } = useTranslation(['homepage', 'marketing']);
  return (
    <section className={styles.section} aria-labelledby="home-elsewhere-title">
      <div className={styles.container}>
        <h2 id="home-elsewhere-title" className={styles.sectionTitle}>
          {t('elsewhere.heading')}
        </h2>
        <div className={styles.elsewhere}>
          <div className={styles.elsewhereBlock}>
            <h3 className={styles.blockTitle}>{t('elsewhere.appTitle')}</h3>
            <p className={styles.blockBody}>
              {t('marketing:nativeApp.feature1Body')}
            </p>
            <p className={styles.blockBody}>{t('marketing:nativeApp.faq1A')}</p>
            <Link
              to="/app/"
              className={styles.textLink}
              onClick={() =>
                track('home_native_app_link_clicked', {
                  placement: APP_LINK_PLACEMENT,
                })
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
              href="/documentation/start-here/use-in-claude/"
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

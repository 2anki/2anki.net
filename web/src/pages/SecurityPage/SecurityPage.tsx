import { useTranslation } from 'react-i18next';

import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import styles from '../../styles/shared.module.css';
import pageStyles from './SecurityPage.module.css';

export default function SecurityPage() {
  useCanonicalLink(canonicalUrl('/security'));
  const { t } = useTranslation('marketing');
  return (
    <div className={styles.page}>
      <h1 className={styles.title}>{t('security.title')}</h1>

      <section className={pageStyles.section}>
        <h2>{t('security.reportTitle')}</h2>
        <p>{t('security.reportBody')}</p>
      </section>

      <section className={pageStyles.section}>
        <h2>{t('security.includeTitle')}</h2>
        <p>{t('security.includeBody')}</p>
      </section>

      <section className={pageStyles.section}>
        <h2>{t('security.scopeTitle')}</h2>
        <p>{t('security.scopeIn')}</p>
        <p>{t('security.scopeOut')}</p>
      </section>

      <section className={pageStyles.section}>
        <h2>{t('security.responseTitle')}</h2>
        <p>{t('security.responseBody')}</p>
      </section>

      <section className={pageStyles.section}>
        <h2>{t('security.rewardsTitle')}</h2>
        <p>{t('security.rewardsBody')}</p>
      </section>

      <section className={pageStyles.section}>
        <h2>{t('security.ackTitle')}</h2>
        <ul>
          <li>
            <a
              href="https://github.com/endscene665"
              target="_blank"
              rel="noopener noreferrer"
            >
              endscene665
            </a>
            {t('security.ackItem1')}
          </li>
          <li>
            <a href="https://uc.surf" target="_blank" rel="noopener noreferrer">
              Ugur Celik (ucsurf)
            </a>
            {t('security.ackItem2')}
          </li>
          <li>
            <a
              href="https://github.com/the-arma-of-owl"
              target="_blank"
              rel="noopener noreferrer"
            >
              Efe Çam (the-arma-of-owl)
            </a>
            {t('security.ackItem3')}
          </li>
          <li>
            <a
              href="https://just-api.ai"
              target="_blank"
              rel="noopener noreferrer"
            >
              Just API
            </a>
            {t('security.ackItem4')}
          </li>
        </ul>
      </section>
    </div>
  );
}

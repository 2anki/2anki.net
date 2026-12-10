import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  FORMAT_GROUPS,
  FREE_UPLOAD_LABEL,
  PAID_UPLOAD_LABEL,
} from './homeFigures';
import styles from './HomePage.module.css';

export function HomeFormats() {
  const { t } = useTranslation('homepage');
  return (
    <section
      className={`${styles.section} ${styles.sectionAlt}`}
      aria-labelledby="home-formats-title"
    >
      <div className={`${styles.container} ${styles.split}`}>
        <div className={styles.splitLead}>
          <h2 id="home-formats-title" className={styles.sectionTitle}>
            {t('formats.heading')}
          </h2>
          <p className={styles.sectionIntro}>
            {t('formats.intro', {
              free: FREE_UPLOAD_LABEL,
              paid: PAID_UPLOAD_LABEL,
            })}
          </p>
        </div>
        <dl className={styles.formatList}>
          <div className={styles.formatRow}>
            <dt className={styles.formatName}>Notion</dt>
            <dd className={styles.formatDetail}>{t('formats.notionDetail')}</dd>
          </div>
          {FORMAT_GROUPS.map((group) => (
            <div key={group.id} className={styles.formatRow}>
              <dt className={styles.formatName}>{t(`formats.${group.id}`)}</dt>
              <dd className={`${styles.formatDetail} ${styles.extensions}`}>
                {group.extensions.join(' ')}
              </dd>
            </div>
          ))}
          <div className={styles.formatRow}>
            <dt className={styles.formatName}>{t('formats.photos')}</dt>
            <dd className={styles.formatDetail}>
              <Trans
                t={t}
                i18nKey="formats.photosDetail"
                components={{ page: <Link to="/photo-to-deck" /> }}
              />
            </dd>
          </div>
          <div className={styles.formatRow}>
            <dt className={styles.formatName}>{t('formats.deck')}</dt>
            <dd className={styles.formatDetail}>
              <Trans
                t={t}
                i18nKey="formats.deckDetail"
                components={{ page: <Link to="/print/" /> }}
              />
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

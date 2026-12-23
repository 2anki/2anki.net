import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { FREE_UPLOAD_LABEL, PAID_UPLOAD_LABEL } from './homeFigures';
import styles from './HomePage.module.css';

export function HomeFormats() {
  const { t } = useTranslation('homepage');

  return (
    <section
      className={`${styles.section} ${styles.split}`}
      aria-labelledby="home-formats-title"
    >
      <div className={styles.splitLead}>
        <h2
          id="home-formats-title"
          className={`${styles.sectionTitle} ${styles.formatsTitle}`}
        >
          {t('formats.heading')}
        </h2>
        <p className={styles.sectionIntro}>{t('formats.intro')}</p>
        <p className={styles.formatNote}>
          {t('formats.uploadLimits', {
            free: FREE_UPLOAD_LABEL,
            paid: PAID_UPLOAD_LABEL,
          })}
        </p>
      </div>
      <dl className={styles.formatList}>
        <dt className={styles.formatName}>Notion</dt>
        <dd className={styles.formatDetail}>
          <Trans
            t={t}
            i18nKey="formats.notionDetail"
            components={{ extension: <span className={styles.extension} /> }}
          />
        </dd>
        <dt className={styles.formatName}>{t('formats.documents')}</dt>
        <dd className={styles.formatDetail}>{t('formats.documentsDetail')}</dd>
        <dt className={styles.formatName}>{t('formats.slides')}</dt>
        <dd className={styles.formatDetail}>{t('formats.slidesDetail')}</dd>
        <dt className={styles.formatName}>{t('formats.outlines')}</dt>
        <dd className={styles.formatDetail}>OPML.</dd>
        <dt className={styles.formatName}>{t('formats.photos')}</dt>
        <dd className={styles.formatDetail}>
          <Trans
            t={t}
            i18nKey="formats.photosDetail"
            components={{ page: <Link to="/photo-to-deck" /> }}
          />
        </dd>
        <dt className={styles.formatName}>{t('formats.deck')}</dt>
        <dd className={styles.formatDetail}>
          <Trans
            t={t}
            i18nKey="formats.deckDetail"
            components={{ page: <Link to="/print/" /> }}
          />
        </dd>
      </dl>
    </section>
  );
}

import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { track } from '../../lib/analytics/track';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import sharedStyles from '../../styles/shared.module.css';
import { TemplateLibrary } from './TemplateLibrary';
import styles from './TemplatesPage.module.css';

export function TemplatesPage() {
  useCanonicalLink(canonicalUrl('/templates'));
  const { t } = useTranslation('tools');
  return (
    <div className={`${sharedStyles.page} ${styles.gallery}`}>
      <Helmet>
        <title>{t('templates.pageTitle')} | 2anki</title>
      </Helmet>
      <header className={styles.pageHeaderRow}>
        <div>
          <h1 className={sharedStyles.title}>{t('templates.heading')}</h1>
          <p className={sharedStyles.subtitle}>{t('templates.subtitle')}</p>
        </div>
        <Link
          to="/templates/new"
          onClick={() => track('note_type_gallery_used', { action: 'new' })}
          className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
        >
          <svg
            aria-hidden="true"
            width="17"
            height="17"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          >
            <path d="M10 3v14M3 10h14" />
          </svg>
          {t('templates.newNoteType')}
        </Link>
      </header>
      <TemplateLibrary />
    </div>
  );
}

export default TemplatesPage;

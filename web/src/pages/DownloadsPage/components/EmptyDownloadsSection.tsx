import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import sharedStyles from '../../../styles/shared.module.css';
import styles from './EmptyDownloadsSection.module.css';

interface Props {
  isEmpty: boolean;
}

export function EmptyDownloadsSection({ isEmpty }: Readonly<Props>) {
  const { t } = useTranslation();
  if (!isEmpty) {
    return null;
  }
  return (
    <section className={styles.empty}>
      <h2 className={sharedStyles.sectionTitle}>
        {t('downloads.empty.title')}
      </h2>
      <p className={sharedStyles.subtitle}>{t('downloads.empty.body')}</p>
      <div className={styles.actions}>
        <Link
          to="/notion"
          className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
        >
          {t('downloads.empty.makeDeck')}
        </Link>
        <Link to="/upload/" className={sharedStyles.btnSecondary}>
          {t('downloads.empty.uploadFile')}
        </Link>
      </div>
    </section>
  );
}

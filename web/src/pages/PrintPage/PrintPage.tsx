import { useTranslation } from 'react-i18next';
import styles from '../../styles/shared.module.css';
import pageStyles from './components/PrintForm.module.css';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import PrintForm from './components/PrintForm';

export function PrintPage() {
  useCanonicalLink(canonicalUrl('/print'));
  const { t } = useTranslation('tools');
  return (
    <div className={pageStyles.page}>
      <header>
        <h1 className={styles.title}>{t('print.title')}</h1>
        <p className={styles.subtitle}>{t('print.subtitle')}</p>
      </header>
      <PrintForm />
      <p className={pageStyles.retention}>{t('print.autoDelete')}</p>
    </div>
  );
}

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import UploadForm from '../UploadPage/components/UploadForm/UploadForm';
import type { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { track } from '../../lib/analytics/track';
import sharedStyles from '../../styles/shared.module.css';
import { DOC_STARTS } from './docStarts';
import styles from './DocsPage.module.css';

interface DocStartProps {
  slug: string;
  setErrorMessage: ErrorHandlerType;
}

export function DocStart({ slug, setErrorMessage }: Readonly<DocStartProps>) {
  const { t } = useTranslation('docs');
  const start = DOC_STARTS.get(slug);
  if (start == null) return null;

  if (start.kind === 'upload') {
    return (
      <section className={styles.docStart}>
        <UploadForm setErrorMessage={setErrorMessage} deckHeadingLevel={2} />
      </section>
    );
  }

  return (
    <div className={styles.docStart}>
      <Link
        to={start.href}
        className={`${sharedStyles.btnPrimary} ${styles.docStartButton}`}
        onClick={() =>
          track('docs_start_clicked', { path: `/documentation/${slug}` })
        }
      >
        {t(`start.${start.labelKey}`)}
      </Link>
    </div>
  );
}

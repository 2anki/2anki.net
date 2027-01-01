import { useTranslation } from 'react-i18next';
import styles from '../ImportPage.module.css';

interface ImportProgressProps {
  imported: number;
  total: number;
  fileName: string;
  pageTitle: string;
  statusText: string | null;
}

export default function ImportProgress({
  imported,
  total,
  fileName,
  pageTitle,
  statusText,
}: Readonly<ImportProgressProps>) {
  const { t } = useTranslation('tools');
  const isUploadingImages = statusText?.startsWith('uploading') ?? false;
  const hasCount = total > 0 && !isUploadingImages;

  return (
    <div className={styles.progressContainer}>
      <h1 className={styles.progressTitle}>{t('import.progressTitle')}</h1>
      {fileName && pageTitle && (
        <p className={styles.progressSummary} data-hj-suppress>
          {fileName} &rarr; {pageTitle}
        </p>
      )}
      <progress
        className={styles.progressBar}
        aria-label={t('import.progressTitle')}
        max={hasCount ? total : undefined}
        value={hasCount ? imported : undefined}
      />
      {(isUploadingImages || hasCount) && (
        <>
          <p className={styles.progressCount} role="status">
            {isUploadingImages
              ? (statusText ?? '').replace('uploading images ', () =>
                  t('import.uploadingImagesLabel')
                )
              : t('import.progressCount', { imported, total })}
          </p>
          <p className={styles.progressReassurance}>
            {isUploadingImages
              ? t('import.uploadingReassurance')
              : t('import.progressReassurance')}
          </p>
        </>
      )}
    </div>
  );
}

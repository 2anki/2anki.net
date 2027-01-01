import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import sharedStyles from '../../styles/shared.module.css';
import styles from './ImportPage.module.css';
import ApkgDropZone from './components/ApkgDropZone';
import NotionPagePicker from './components/NotionPagePicker';
import ImportProgress from './components/ImportProgress';
import useImportJob from './hooks/useImportJob';
import useNotionData from '../SearchPage/helpers/useNotionData';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { notionLinkWithoutTitle } from '../../lib/notion/notionLinkWithoutTitle';
import { isPayingUser } from '../../components/NavigationBar/helpers/getPlanLabel';

interface ImportPageProps {
  setError: (error: unknown) => void;
}

interface CompletedNoticeProps {
  truncated: boolean;
  imported: number;
  totalNotes: number;
  pageTitle: string;
}

function CompletedNotice({
  truncated,
  imported,
  totalNotes,
  pageTitle,
}: Readonly<CompletedNoticeProps>) {
  const { t } = useTranslation('tools');
  if (truncated) {
    return <>{t('import.completedTruncated', { imported, totalNotes })}</>;
  }
  return (
    <>
      {pageTitle
        ? t('import.completedToPage', { imported, pageTitle })
        : t('import.completedToDefault', { imported })}
    </>
  );
}

export default function ImportPage({ setError }: Readonly<ImportPageProps>) {
  const { t } = useTranslation('tools');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [selectedPage, setSelectedPage] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const notionData = useNotionData(get2ankiApi());
  const { data: userLocals } = useUserLocals();
  const paying = isPayingUser(userLocals?.locals);
  const job = useImportJob();

  const heading = (
    <h1 className={sharedStyles.title}>{t('common:nav.ankiToNotion')}</h1>
  );
  const isConnected = notionData.connected === true;
  const isUploading = job.phase === 'uploading';
  const isPolling = job.phase === 'polling';
  const isCompleted = job.phase === 'completed';
  const isFailed = job.phase === 'failed';
  const isRunning = isUploading || isPolling;

  const handleFileSelected = useCallback((f: File) => {
    setFile(f);
    setFileError(null);
  }, []);

  const handleFileRejected = useCallback((message: string) => {
    setFile(null);
    setSelectedPage(null);
    setFileError(message);
  }, []);

  const startImport = async (destination: typeof selectedPage) => {
    if (file == null) return;
    setSelectedPage(destination);
    try {
      await job.submit(file, destination?.id);
    } catch (err) {
      setError(err);
    }
  };

  const handleReset = useCallback(() => {
    job.reset();
    setFile(null);
    setFileError(null);
    setSelectedPage(null);
  }, [job]);

  if (notionData.loading) {
    return (
      <div className={styles.page}>
        {heading}
        <div className={sharedStyles.flexCenter}>
          <div className={sharedStyles.spinnerSmall} />
        </div>
      </div>
    );
  }

  if (notionData.error) {
    return (
      <div className={styles.page}>
        {heading}
        <p role="alert">
          {t('errors:messages.notionConnectionLookupFailed.title')}
        </p>
        <div>
          <button
            type="button"
            className={sharedStyles.btnSecondary}
            onClick={notionData.refetch}
          >
            {t('import.tryAgain')}
          </button>
        </div>
      </div>
    );
  }

  if (!isConnected) {
    return (
      <div className={styles.page}>
        <header>
          {heading}
          <p className={sharedStyles.subtitle}>{t('import.connectSubtitle')}</p>
        </header>
        <Link
          to="/notion"
          className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
        >
          {t('import.connectCta')}
        </Link>
        <p className={sharedStyles.subtitle}>{t('import.connectPrivacy')}</p>
      </div>
    );
  }

  if (isCompleted) {
    return (
      <div className={styles.page}>
        {heading}
        <div
          role="status"
          className={sharedStyles.notificationSuccess}
          data-hj-suppress
        >
          <CompletedNotice
            truncated={job.truncated}
            imported={job.progress.imported}
            totalNotes={job.progress.total_notes}
            pageTitle={selectedPage?.title ?? ''}
          />
        </div>
        <div className={styles.actions}>
          {job.notionPageUrl && (
            <a
              href={
                notionLinkWithoutTitle(job.notionPageUrl) ?? job.notionPageUrl
              }
              data-hj-suppress
              target="_blank"
              rel="noopener noreferrer"
              className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
            >
              {t('import.openInNotion')}
            </a>
          )}
          <button
            type="button"
            className={`${sharedStyles.btnSecondary} ${sharedStyles.btnInline}`}
            onClick={handleReset}
          >
            {t('import.importAnother')}
          </button>
        </div>
      </div>
    );
  }

  if (isFailed) {
    const isUpgradeError =
      job.errorMessage?.includes('Upgrade') ||
      job.errorMessage?.includes('Free plan');
    const partialProgress =
      !isUpgradeError &&
      job.progress.total_notes > 0 &&
      job.errorMessage == null;
    return (
      <div className={styles.page}>
        {heading}
        <div role="alert" className={sharedStyles.notificationDanger}>
          {isUpgradeError && job.errorMessage}
          {partialProgress &&
            t('import.partialProgress', {
              imported: job.progress.imported,
              totalNotes: job.progress.total_notes,
            })}
          {!isUpgradeError &&
            !partialProgress &&
            (job.errorMessage ?? t('import.genericError'))}
        </div>
        <div className={styles.actions}>
          {isUpgradeError ? (
            <Link
              to="/pricing/"
              className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
            >
              {t('import.viewPlans')}
            </Link>
          ) : (
            <button
              type="button"
              className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
              onClick={() => {
                setSelectedPage(null);
                job.reset();
              }}
            >
              {t('import.tryAgain')}
            </button>
          )}
          <button
            type="button"
            className={`${sharedStyles.btnSecondary} ${sharedStyles.btnInline}`}
            onClick={handleReset}
          >
            {isUpgradeError
              ? t('import.trySmallerDeck')
              : t('import.startOver')}
          </button>
        </div>
      </div>
    );
  }

  if (isRunning) {
    return (
      <div className={styles.page}>
        <ImportProgress
          imported={job.progress.imported}
          total={job.progress.total_notes}
          fileName={file?.name ?? ''}
          pageTitle={selectedPage?.title ?? '2anki Imports'}
          statusText={job.statusText}
        />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <header>
        {heading}
        <p className={sharedStyles.subtitle}>{t('import.subtitle')}</p>
      </header>

      <section>
        <h2 className={styles.stepTitle}>{t('import.step1')}</h2>
        <ApkgDropZone
          file={file}
          onFileSelected={handleFileSelected}
          onFileRejected={handleFileRejected}
          disabled={isRunning}
        />
        {fileError && (
          <p role="alert" className={styles.dropZoneError}>
            {fileError}
          </p>
        )}
        {userLocals && !paying && (
          <p className={styles.planNotice}>
            {t('import.freePlanNotice')}{' '}
            <Link to="/pricing/">{t('import.upgradeUnlimitedImports')}</Link>
          </p>
        )}
      </section>

      {file && (
        <section className={styles.destination}>
          <h2 className={styles.stepTitle}>{t('import.step2')}</h2>
          <div className={styles.quickImportBlock}>
            <button
              type="button"
              className={
                selectedPage
                  ? sharedStyles.btnSecondary
                  : `${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`
              }
              aria-describedby="quick-import-help"
              onClick={() => startImport(null)}
            >
              {t('import.quickImport')}
            </button>
            <p id="quick-import-help" className={sharedStyles.subtitle}>
              {t('import.quickImportHelp')}
            </p>
          </div>
          <div className={styles.quickImportDivider}>
            {t('import.orChoosePage')}
          </div>
          <NotionPagePicker
            selectedPageId={selectedPage?.id ?? null}
            onPageSelected={setSelectedPage}
            disabled={isRunning}
          />
          <p className={sharedStyles.subtitle}>{t('import.pagePickerHelp')}</p>
          <button
            type="button"
            className={sharedStyles.btnPrimary}
            disabled={selectedPage == null}
            onClick={() => selectedPage && startImport(selectedPage)}
          >
            {t('import.importToSelected')}
          </button>
        </section>
      )}
    </div>
  );
}

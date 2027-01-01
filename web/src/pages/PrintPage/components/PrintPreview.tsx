import { ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import styles from './PrintForm.module.css';
import sharedStyles from '../../../styles/shared.module.css';

export type PrintPreviewState = 'rendering' | 'ready' | 'empty' | 'error';

// Mirrors MAX_CARDS in src/usecases/apkg/ExportApkgToPdfUseCase.ts, which refuses a larger free PDF.
const FREE_PDF_MAX_CARDS = 1000;

function freePrintLedeFor(
  freePrintUsed: boolean,
  totalCards: number,
  t: TFunction
): string {
  if (freePrintUsed) {
    return t('print.previewFreePdfUsed');
  }
  if (totalCards > FREE_PDF_MAX_CARDS) {
    return t('print.previewFreePdfOverLimit', { limit: FREE_PDF_MAX_CARDS });
  }
  return t('print.previewFreePdfLeft');
}

interface PrintPreviewProps {
  state: PrintPreviewState;
  imageSrc: string | null;
  totalCards: number;
  previewedCards: number;
  paying: boolean;
  freePrintAvailable: boolean | null;
  optionsChanged: boolean;
  downloadBusy: boolean;
  passBusy: boolean;
  errorMessage: string | null;
  downloadError?: ReactNode;
  onRetry?: () => void;
  onUpdatePreview: () => void;
  onDownload: () => void;
  onPass: () => void;
  onPreviewAnother: () => void;
}

export default function PrintPreview({
  state,
  imageSrc,
  totalCards,
  previewedCards,
  paying,
  freePrintAvailable,
  optionsChanged,
  downloadBusy,
  passBusy,
  errorMessage,
  downloadError = null,
  onRetry,
  onUpdatePreview,
  onDownload,
  onPass,
  onPreviewAnother,
}: PrintPreviewProps) {
  const { t } = useTranslation('tools');
  const [zoomed, setZoomed] = useState(false);

  if (state === 'rendering') {
    return (
      <div
        className={sharedStyles.notificationInfo}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.75rem',
          marginTop: '1rem',
        }}
        role="status"
      >
        <div className={sharedStyles.spinnerSmall} />
        <span>{t('print.makingPreview')}</span>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className={styles.previewPanel}>
        <p className={sharedStyles.notificationDanger} role="alert">
          {errorMessage}
        </p>
        <div className={styles.previewActions}>
          {onRetry != null && (
            <button
              type="button"
              className={sharedStyles.btnPrimary}
              onClick={onRetry}
            >
              {t('print.tryAgain')}
            </button>
          )}
          <button
            type="button"
            className={sharedStyles.btnSecondary}
            onClick={onPreviewAnother}
          >
            {t('print.previewAnother')}
          </button>
        </div>
      </div>
    );
  }

  if (state === 'empty') {
    return (
      <div className={styles.previewPanel}>
        <p className={sharedStyles.notificationInfo} role="status">
          {t('print.emptyDeck')}
        </p>
        <div className={styles.previewActions}>
          <button
            type="button"
            className={sharedStyles.btnSecondary}
            onClick={onPreviewAnother}
          >
            {t('print.previewAnother')}
          </button>
        </div>
      </div>
    );
  }

  const caption =
    previewedCards >= totalCards
      ? t('print.previewAll', { count: previewedCards })
      : t('print.previewOfTotal', { count: previewedCards, total: totalCards });
  const freePrintUsed = !paying && freePrintAvailable === false;
  const freePrintLede = freePrintLedeFor(freePrintUsed, totalCards, t);

  return (
    <div className={styles.previewPanel}>
      {optionsChanged ? (
        <button
          type="button"
          className={sharedStyles.btnOutline}
          onClick={onUpdatePreview}
          disabled={downloadBusy || passBusy}
        >
          {t('print.updatePreview')}
        </button>
      ) : (
        <figure className={styles.previewFigure}>
          <div
            className={styles.previewImageWrap}
            data-zoomed={zoomed}
            data-hj-suppress
          >
            <button
              type="button"
              className={styles.previewImageButton}
              aria-label={caption}
              aria-pressed={zoomed}
              onClick={() => setZoomed((value) => !value)}
            >
              {imageSrc != null && (
                <img src={imageSrc} alt="" className={styles.previewImage} />
              )}
            </button>
          </div>
          <figcaption className={styles.previewCaption} aria-live="polite">
            <span className={styles.previewCaptionLine}>{caption}</span>
            <span className={styles.previewCaptionNote}>
              {t('print.previewPaperNote')}
            </span>
          </figcaption>
        </figure>
      )}
      {!paying && <p className={styles.previewLede}>{freePrintLede}</p>}

      {downloadError}

      <div className={styles.previewActions}>
        {freePrintUsed ? (
          <>
            <button
              type="button"
              className={sharedStyles.btnPrimary}
              onClick={onPass}
              disabled={passBusy}
            >
              {t('print.unlockWithPass')}
            </button>
            <Link to="/pricing/" className={styles.previewTertiaryLink}>
              {t('print.seeAllPlans')}
            </Link>
          </>
        ) : (
          <>
            <button
              type="button"
              className={sharedStyles.btnPrimary}
              onClick={onDownload}
              disabled={downloadBusy}
              aria-live="polite"
            >
              {downloadBusy ? t('print.makingPdf') : t('print.downloadFullPdf')}
            </button>
            {!paying && (
              <span className={styles.previewHint}>
                {t('print.usesFreePdf')}
              </span>
            )}
          </>
        )}
      </div>

      <button
        type="button"
        className={styles.previewAnotherLink}
        disabled={downloadBusy || passBusy}
        onClick={onPreviewAnother}
      >
        {t('print.previewAnother')}
      </button>
    </div>
  );
}

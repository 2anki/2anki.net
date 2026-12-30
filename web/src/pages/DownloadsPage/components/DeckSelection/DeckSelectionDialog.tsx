import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import sharedStyles from '../../../../styles/shared.module.css';
import { useDialog } from '../../../../lib/hooks/useDialog';
import {
  buildDeckSelection,
  type DeckSelectionFormat,
  type DeckSelectionResult,
  type MissingSelectionDeck,
  type SelectionDeck,
} from '../../../../lib/backend/buildDeckSelection';
import type { SelectableDeck } from '../../helpers/selectableDeck';
import { formatMegabytes } from './formatMegabytes';
import { MissingDeckLines } from './MissingDeckLines';
import styles from './DeckSelection.module.css';

export interface BuiltSelection {
  token: string;
  format: DeckSelectionFormat;
  requested: number;
  included: SelectionDeck[];
  missing: MissingSelectionDeck[];
}

type Failure = Exclude<DeckSelectionResult, { kind: 'ready' }>;

const FORMATS: readonly DeckSelectionFormat[] = ['zip', 'merged'];

function FailureMessage({
  failure,
  format,
  count,
}: Readonly<{
  failure: Failure;
  format: DeckSelectionFormat;
  count: number;
}>) {
  const { t, i18n } = useTranslation('bulkdownload');
  switch (failure.kind) {
    case 'too_large':
      return (
        <p>
          {t('tooLarge', {
            count,
            size: formatMegabytes(failure.bytes, i18n.language),
            limit: formatMegabytes(failure.limitBytes, i18n.language),
          })}
        </p>
      );
    case 'nothing_to_download':
      return (
        <>
          <p>{t('nothingDownloaded')}</p>
          {format === 'merged' && <p>{t('mergedNeedsTwo')}</p>}
          <MissingDeckLines missing={failure.missing} />
        </>
      );
    case 'not_found':
      return <p>{t('notFound')}</p>;
    case 'busy':
      return <p>{t('busy')}</p>;
    case 'already_building':
      return <p>{t('alreadyBuilding')}</p>;
    default:
      return <p>{t('failed')}</p>;
  }
}

export function DeckSelectionDialog({
  decks,
  onClose,
  onBuilt,
}: Readonly<{
  decks: SelectableDeck[];
  onClose: () => void;
  onBuilt: (selection: BuiltSelection) => void;
}>) {
  const { t } = useTranslation('bulkdownload');
  const dialogRef = useDialog(true, onClose);
  const headingId = useId();
  const optionName = useId();
  const [format, setFormat] = useState<DeckSelectionFormat>('zip');
  const [building, setBuilding] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const mounted = useRef(true);
  const count = decks.length;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function download() {
    setBuilding(true);
    setFailure(null);
    const result = await buildDeckSelection(
      decks.map((deck) => deck.key),
      format
    );
    if (!mounted.current) return;
    setBuilding(false);
    if (result.kind === 'ready') {
      onBuilt({
        token: result.token,
        format,
        requested: count,
        included: result.included,
        missing: result.missing,
      });
    } else {
      setFailure(result);
    }
  }

  const buildingLine =
    format === 'zip'
      ? t('buildingZip', { count })
      : t('buildingMerged', { count });

  return (
    <dialog
      ref={dialogRef}
      className={sharedStyles.dialog}
      aria-labelledby={headingId}
    >
      <div className={sharedStyles.modalCard}>
        <div className={sharedStyles.modalHeader}>
          <h2 id={headingId} className={sharedStyles.modalHeaderTitle}>
            {t('dialogTitle', { count })}
          </h2>
          <button
            type="button"
            className={sharedStyles.modalClose}
            onClick={onClose}
            aria-label={t('close')}
          >
            ×
          </button>
        </div>
        <div className={sharedStyles.modalBody}>
          <fieldset className={styles.formats} disabled={building}>
            <legend className={styles.legend}>{t('formatLegend')}</legend>
            {FORMATS.map((option) => (
              <label
                key={option}
                className={`${styles.option} ${format === option ? styles.optionSelected : ''}`}
              >
                <input
                  type="radio"
                  name={optionName}
                  value={option}
                  checked={format === option}
                  onChange={() => {
                    setFormat(option);
                    setFailure(null);
                  }}
                />
                <span className={styles.optionText}>
                  <span className={styles.optionLabel}>
                    {option === 'zip' ? t('zipTitle') : t('mergedTitle')}
                  </span>
                  <span className={styles.optionBody}>
                    {option === 'zip'
                      ? t('zipBody', { count })
                      : t('mergedBody')}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <div aria-live="polite">
            {building && (
              <p className={styles.building}>
                <span className={sharedStyles.spinnerSmall} aria-hidden />
                {buildingLine}
              </p>
            )}
          </div>
          {failure != null && (
            <div className={styles.failure} role="alert">
              <FailureMessage failure={failure} format={format} count={count} />
            </div>
          )}
        </div>
        <div className={sharedStyles.modalFooter}>
          <button
            type="button"
            className={sharedStyles.btnSecondary}
            onClick={onClose}
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            className={sharedStyles.btnPrimary}
            onClick={download}
            disabled={building}
          >
            {t('download')}
          </button>
        </div>
      </div>
    </dialog>
  );
}

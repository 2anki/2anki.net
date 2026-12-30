import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import sharedStyles from '../../../../styles/shared.module.css';
import { track } from '../../../../lib/analytics/track';
import { selectionDownloadUrl } from '../../../../lib/backend/buildDeckSelection';
import {
  MAX_SELECTED_DECKS,
  type SelectableDeck,
} from '../../helpers/selectableDeck';
import {
  DeckSelectionDialog,
  type BuiltSelection,
} from './DeckSelectionDialog';
import { MissingDeckLines } from './MissingDeckLines';
import styles from './DeckSelection.module.css';

function startDownload(url: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = '';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function DownloadNotice({
  built,
  onDismiss,
}: Readonly<{ built: BuiltSelection; onDismiss: () => void }>) {
  const { t } = useTranslation('bulkdownload');
  const count = built.included.length;
  return (
    <>
      <div className={styles.barText}>
        <p className={styles.barLine}>
          {built.format === 'zip'
            ? t('downloadingZip', { count })
            : t('downloadingMerged', { count })}
        </p>
        {built.missing.length > 0 && (
          <>
            <p className={styles.barLine}>
              {t('partial', { count: built.requested, included: count })}
            </p>
            <MissingDeckLines missing={built.missing} />
          </>
        )}
      </div>
      <div className={styles.barActions}>
        <button
          type="button"
          className={sharedStyles.btnSecondary}
          onClick={onDismiss}
        >
          {t('dismiss')}
        </button>
      </div>
    </>
  );
}

function SelectionSummary({
  count,
  onClear,
  onDownload,
}: Readonly<{ count: number; onClear: () => void; onDownload: () => void }>) {
  const { t } = useTranslation('bulkdownload');
  return (
    <>
      <div className={styles.barText}>
        <p className={styles.barLine}>
          <Trans
            t={t}
            i18nKey="selected"
            count={count}
            values={{ count }}
            components={{ count: <strong /> }}
          />
        </p>
        {count === 1 && <p className={styles.barHint}>{t('selectOneMore')}</p>}
        {count >= MAX_SELECTED_DECKS && (
          <p className={styles.barHint}>
            {t('maxReached', { max: MAX_SELECTED_DECKS })}
          </p>
        )}
      </div>
      <div className={styles.barActions}>
        <button
          type="button"
          className={sharedStyles.btnSecondary}
          onClick={onClear}
        >
          {t('clear')}
        </button>
        <button
          type="button"
          className={sharedStyles.btnPrimary}
          onClick={onDownload}
          disabled={count < 2}
        >
          {t('download')}
        </button>
      </div>
    </>
  );
}

export function DeckSelectionBar({
  selected,
  onClear,
}: Readonly<{ selected: SelectableDeck[]; onClear: () => void }>) {
  const { t } = useTranslation('bulkdownload');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [built, setBuilt] = useState<BuiltSelection | null>(null);
  const count = selected.length;

  const [previousCount, setPreviousCount] = useState(count);

  if (count !== previousCount) {
    setPreviousCount(count);
    if (count > 0) setBuilt(null);
  }

  function handleBuilt(selection: BuiltSelection) {
    startDownload(selectionDownloadUrl(selection.token));
    track('decks_bulk_downloaded', {
      format: selection.format,
      deck_count: selection.included.length,
      missing_count: selection.missing.length,
    });
    setDialogOpen(false);
    onClear();
    setBuilt(selection);
  }

  const showNotice = count === 0 && built != null;
  if (count === 0 && !showNotice) return null;

  return (
    <section className={styles.bar} aria-label={t('barLabel')}>
      <div className={styles.barInner} role="status">
        {showNotice ? (
          <DownloadNotice built={built} onDismiss={() => setBuilt(null)} />
        ) : (
          <SelectionSummary
            count={count}
            onClear={onClear}
            onDownload={() => setDialogOpen(true)}
          />
        )}
      </div>
      {dialogOpen && (
        <DeckSelectionDialog
          decks={selected}
          onClose={() => setDialogOpen(false)}
          onBuilt={handleBuilt}
        />
      )}
    </section>
  );
}

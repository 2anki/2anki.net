import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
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

const BAR_HEIGHT_PROPERTY = '--selection-bar-height';

function useReserveBarHeight(
  spacerRef: RefObject<HTMLElement | null>,
  barRef: RefObject<HTMLElement | null>,
  mode: 'notice' | 'selection' | null
) {
  // Reserve the new notice height before the next paint. A ResizeObserver
  // alone leaves the old, shorter selection bar's space for one frame.
  useLayoutEffect(() => {
    const spacer = spacerRef.current;
    const bar = barRef.current;
    if (mode == null || spacer == null || bar == null) return;
    const reserve = () => {
      const height = Math.ceil(bar.getBoundingClientRect().height);
      spacer.style.setProperty(BAR_HEIGHT_PROPERTY, `${height}px`);
    };
    reserve();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(reserve);
    observer?.observe(bar);
    return () => observer?.disconnect();
  }, [spacerRef, barRef, mode]);
}

function DownloadNotice({
  built,
  onDismiss,
}: Readonly<{ built: BuiltSelection; onDismiss: () => void }>) {
  const { t } = useTranslation('bulkdownload');
  const dismissRef = useRef<HTMLButtonElement>(null);
  const count = built.included.length;

  useEffect(() => {
    dismissRef.current?.focus();
  }, []);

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
          ref={dismissRef}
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
  downloadRef,
}: Readonly<{
  count: number;
  onClear: () => void;
  onDownload: () => void;
  downloadRef: RefObject<HTMLButtonElement | null>;
}>) {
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
          ref={downloadRef}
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
  focusAfterClose,
}: Readonly<{
  selected: SelectableDeck[];
  onClear: () => void;
  focusAfterClose: RefObject<HTMLElement | null>;
}>) {
  const { t } = useTranslation('bulkdownload');
  const downloadRef = useRef<HTMLButtonElement>(null);
  const spacerRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const returnFocusAfterDialog = useRef(false);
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

  useEffect(() => {
    if (dialogOpen || !returnFocusAfterDialog.current) return;
    returnFocusAfterDialog.current = false;
    downloadRef.current?.focus();
  }, [dialogOpen]);

  function closeDialog() {
    returnFocusAfterDialog.current = true;
    setDialogOpen(false);
  }

  function clearSelection() {
    onClear();
    focusAfterClose.current?.focus();
  }

  function dismissNotice() {
    setBuilt(null);
    focusAfterClose.current?.focus();
  }

  const showNotice = count === 0 && built != null;
  const selectionMode = count > 0 ? 'selection' : null;
  const mode = showNotice ? 'notice' : selectionMode;
  useReserveBarHeight(spacerRef, barRef, mode);
  if (mode == null) return null;

  return (
    <section ref={spacerRef} className={styles.bar} aria-label={t('barLabel')}>
      <div ref={barRef} className={styles.barInner} role="status">
        {showNotice ? (
          <DownloadNotice built={built} onDismiss={dismissNotice} />
        ) : (
          <SelectionSummary
            count={count}
            onClear={clearSelection}
            onDownload={() => setDialogOpen(true)}
            downloadRef={downloadRef}
          />
        )}
      </div>
      {dialogOpen && (
        <DeckSelectionDialog
          decks={selected}
          onClose={closeDialog}
          onBuilt={handleBuilt}
        />
      )}
    </section>
  );
}

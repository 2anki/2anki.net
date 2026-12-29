import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ArrowLeftIcon from '../../components/icons/ArrowLeftIcon';
import { EmptyState } from '../../components/EmptyState/EmptyState';
import { ErrorPresenter } from '../../components/errors/ErrorPresenter';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { SkeletonList } from '../../components/Skeleton/Skeleton';
import type { ApkgPreviewCard } from '../../lib/backend/getApkgPreview';
import styles from './PreviewApkgPage.module.css';
import {
  useApkgPreviewMeta,
  useApkgPreviewStream,
} from './useApkgPreviewStream';
import { CardFrame } from './CardFrame';
import { SharePopover } from './SharePopover';
import {
  CardEditState,
  toEditPayloads,
  withEditMapEntry,
} from './cardEditTypes';
import {
  downloadEditedApkg,
  EditedDownloadOutcome,
} from './downloadEditedApkg';
import { keepEditDraft, savedEditDraft } from './editDrafts';
import { cardListText, sharedDeckName } from './deckSummary';
import { isFinalRefusal } from '../../lib/shouldRetryQuery';
import { matchesMediaQuery, useMediaQuery } from './useMediaQuery';

const SIDE_BY_SIDE_QUERY = '(min-width: 940px)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function indent(depth: number): string {
  if (depth <= 0) return '';
  return `${'  '.repeat(depth)}↳ `;
}

function deckLeaf(card: ApkgPreviewCard): string {
  if (Array.isArray(card.deckPath) && card.deckPath.length > 0) {
    return card.deckPath[card.deckPath.length - 1];
  }
  return card.deckName.split('::').pop() ?? card.deckName;
}

const listTextByCard = new WeakMap<ApkgPreviewCard, string>();

function listTextOf(card: ApkgPreviewCard): string {
  const cached = listTextByCard.get(card);
  if (cached !== undefined) return cached;
  const text = cardListText(card.front);
  listTextByCard.set(card, text);
  return text;
}

interface CardListRowProps {
  card: ApkgPreviewCard;
  position: number;
  isCurrent: boolean;
  leftOut: boolean;
  onPick: (cardId: number) => void;
}

const CardListRow = memo(function CardListRow({
  card,
  position,
  isCurrent,
  leftOut,
  onPick,
}: Readonly<CardListRowProps>) {
  const { t } = useTranslation('previews');
  const frontClass = leftOut
    ? `${styles.cardRowFront} ${styles.cardRowLeftOut}`
    : styles.cardRowFront;
  return (
    <li>
      <button
        type="button"
        className={styles.cardRow}
        aria-current={isCurrent ? 'true' : undefined}
        onClick={() => onPick(card.id)}
      >
        <span className={styles.cardRowNumber}>{position}</span>
        <span className={styles.cardRowText}>
          <span className={frontClass} data-hj-suppress>
            {listTextOf(card) || t('apkg.noFrontText')}
          </span>
          <span className={styles.cardRowMeta} data-hj-suppress>
            {deckLeaf(card)} · {card.templateName}
            {leftOut && ` · ${t('apkg.leftOut')}`}
          </span>
        </span>
      </button>
    </li>
  );
});

function BackToDownloadsLink() {
  const { t } = useTranslation('previews');
  return (
    <Link to="/downloads" className={styles.backLink}>
      <ArrowLeftIcon width={14} height={14} />
      {t('apkg.backToDownloads')}
    </Link>
  );
}

interface DeckCountProps {
  isLoading: boolean;
  totalCards: number | undefined;
}

function DeckCount({ isLoading, totalCards }: Readonly<DeckCountProps>) {
  const { t } = useTranslation('previews');
  if (isLoading) return <span>{t('apkg.loadingDeck')}</span>;
  if (totalCards == null) return null;
  return (
    <span>
      <span className={styles.countValue}>{totalCards}</span>{' '}
      {t('apkg.cardsWord', { count: totalCards })}
    </span>
  );
}

interface PreviewApkgPageProps {
  setError: ErrorHandlerType;
}

export default function PreviewApkgPage({
  setError,
}: Readonly<PreviewApkgPageProps>) {
  const { t } = useTranslation('previews');
  const { key } = useParams<{ key: string }>();
  const sentinelRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const [deckId, setDeckId] = useState<number | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [editMap, setEditMap] = useState<Map<number, CardEditState>>(() =>
    savedEditDraft(key)
  );
  const [editsKey, setEditsKey] = useState(key);
  if (editsKey !== key) {
    setEditsKey(key);
    setEditMap(savedEditDraft(key));
  }
  const [downloading, setDownloading] = useState(false);
  const [refusedDownload, setRefusedDownload] =
    useState<EditedDownloadOutcome | null>(null);

  const sideBySide = useMediaQuery(SIDE_BY_SIDE_QUERY);
  const meta = useApkgPreviewMeta(key);
  const stream = useApkgPreviewStream(key, deckId);

  const fatal = stream.error != null && !stream.data;

  const hasCards = stream.data != null;

  useEffect(() => {
    if (!hasCards) return;
    const firstError = stream.error ?? meta.error;
    if (firstError) setError(firstError);
  }, [hasCards, stream.error, meta.error, setError]);

  useEffect(() => {
    if (!sentinelRef.current) return;
    const node = sentinelRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          entries[0]?.isIntersecting &&
          stream.hasNextPage &&
          !stream.isFetchingNextPage
        ) {
          stream.fetchNextPage();
        }
      },
      { rootMargin: '400px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [stream]);

  useEffect(() => {
    const hasEdits = editMap.size > 0;
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = '';
    }
    if (hasEdits) {
      window.addEventListener('beforeunload', handleBeforeUnload);
    }
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [editMap]);

  useEffect(() => {
    if (editsKey === key) keepEditDraft(key, editMap);
  }, [key, editsKey, editMap]);

  const cards = useMemo(
    () => stream.data?.pages.flatMap((page) => page.cards) ?? [],
    [stream.data]
  );

  const deletedCount = useMemo(
    () => Array.from(editMap.values()).filter((state) => state.deleted).length,
    [editMap]
  );

  const handleEdit = useCallback((cardId: number, state: CardEditState) => {
    setEditMap((prev) => withEditMapEntry(prev, cardId, state));
  }, []);

  const pickFromList = useCallback((cardId: number) => {
    setSelectedId(cardId);
    const panel = detailRef.current;
    if (panel == null) return;
    const { top } = panel.getBoundingClientRect();
    if (top >= 0 && top < globalThis.innerHeight) return;
    panel.scrollIntoView({
      block: 'start',
      behavior: matchesMediaQuery(REDUCED_MOTION_QUERY) ? 'auto' : 'smooth',
    });
    panel.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (sideBySide && detailRef.current != null) {
      detailRef.current.scrollTop = 0;
    }
  }, [selectedId, deckId, sideBySide]);

  const handleRestoreAll = useCallback(() => {
    setEditMap(new Map());
    setRefusedDownload(null);
  }, []);

  async function handleDownload() {
    if (!key) return;
    setDownloading(true);
    setRefusedDownload(null);
    try {
      const outcome = await downloadEditedApkg(key, toEditPayloads(editMap));
      if (outcome.refused > 0) setRefusedDownload(outcome);
    } catch (err) {
      setError(err as Error);
    } finally {
      setDownloading(false);
    }
  }

  if (!key) {
    return (
      <div className={styles.page}>
        <p className={styles.empty}>{t('apkg.missingId')}</p>
      </div>
    );
  }

  if (fatal) {
    return (
      <div className={styles.page}>
        <BackToDownloadsLink />
        <h1 className={styles.title}>{t('apkg.previewTitle')}</h1>
        <ErrorPresenter
          error={stream.error}
          onRetry={
            isFinalRefusal(stream.error) ? undefined : () => stream.refetch()
          }
        />
      </div>
    );
  }

  const filteredTotal = stream.data?.pages[0]?.total;
  const totalAll = meta.data?.totalCards ?? 0;
  const loadedCount = cards.length;
  const decks = Array.isArray(meta.data?.decks) ? meta.data.decks : [];
  const selectedDeck = decks.find((d) => d.id === deckId) ?? null;
  const isApkgKey = key.endsWith('.apkg');
  const hasEdits = editMap.size > 0;
  const activeCards = totalAll - deletedCount;
  const listTotal = filteredTotal ?? selectedDeck?.cardCount ?? totalAll;
  const heading = sharedDeckName(decks) ?? t('apkg.deckPreview');

  const selectedIndex = Math.max(
    0,
    cards.findIndex((card) => card.id === selectedId)
  );
  const selectedCard = cards[selectedIndex] ?? null;
  const selectedLeftOut =
    selectedCard != null && editMap.get(selectedCard.id)?.deleted === true;

  const selectAt = (index: number) => {
    const card = cards[index];
    if (card != null) setSelectedId(card.id);
  };

  const atLoadedEnd = selectedIndex >= cards.length - 1;

  const stepNext = async () => {
    if (!atLoadedEnd) {
      selectAt(selectedIndex + 1);
      return;
    }
    const steppedFrom = selectedId;
    const nextIndex = selectedIndex + 1;
    const result = await stream.fetchNextPage({ cancelRefetch: false });
    const next = result.data?.pages.flatMap((page) => page.cards)[nextIndex];
    if (next == null) return;
    setSelectedId((current) => (current === steppedFrom ? next.id : current));
  };

  return (
    <div className={styles.page}>
      <BackToDownloadsLink />

      <header className={styles.header}>
        <div className={styles.headerText}>
          <h1 className={styles.title} data-hj-suppress>
            {heading}
          </h1>
          <p className={styles.counts}>
            <DeckCount
              isLoading={meta.isLoading}
              totalCards={meta.data?.totalCards}
            />
            {decks.length > 1 && (
              <span>{t('apkg.decksCount', { count: decks.length })}</span>
            )}
            {deletedCount > 0 && (
              <span>
                <span className={styles.countValue}>{deletedCount}</span>{' '}
                {t('apkg.leftOut')}
              </span>
            )}
          </p>
        </div>
        <div className={styles.actions}>
          {isApkgKey && <SharePopover uploadKey={key} />}
          {hasEdits && (
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={handleRestoreAll}
            >
              {t('apkg.restoreAll')}
            </button>
          )}
          {isApkgKey && totalAll > 0 && (
            <button
              type="button"
              className={styles.downloadButton}
              onClick={handleDownload}
              disabled={downloading}
            >
              {hasEdits
                ? t('apkg.downloadDeckCount', { count: activeCards })
                : t('apkg.downloadDeck')}
            </button>
          )}
        </div>
      </header>

      {refusedDownload != null && (
        <p className={styles.refusedNotice} role="alert">
          {refusedDownload.saved
            ? t('apkg.editsRefusedSaved', { count: refusedDownload.refused })
            : t('apkg.editsRefusedNothingSaved')}
        </p>
      )}

      <div className={styles.workspace}>
        <div className={styles.listColumn}>
          {decks.length > 1 && (
            <label className={styles.deckFilter}>
              <span>{t('apkg.deckLabel')}</span>
              <select
                value={deckId ?? ''}
                onChange={(event) => {
                  const raw = event.target.value;
                  setDeckId(raw === '' ? null : Number.parseInt(raw, 10));
                }}
                data-hj-suppress
              >
                <option value="">
                  {t('apkg.allDecks', { count: totalAll })}
                </option>
                {decks.map((deck) => (
                  <option key={deck.id} value={deck.id}>
                    {indent(Math.max(0, deck.path.length - 1))}
                    {deck.path[deck.path.length - 1] ?? deck.fullName} (
                    {deck.cardCount})
                  </option>
                ))}
              </select>
            </label>
          )}
          {stream.isLoading && cards.length === 0 && <SkeletonList count={4} />}
          {!stream.isLoading && cards.length === 0 && (
            <EmptyState
              title={t('apkg.emptyTitle')}
              description={t('apkg.emptyDescription')}
            />
          )}
          {cards.length > 0 && (
            <div className={styles.listBox}>
              <ul className={styles.cardList} aria-label={t('apkg.cardList')}>
                {cards.map((card, index) => (
                  <CardListRow
                    key={card.id}
                    card={card}
                    position={index + 1}
                    isCurrent={index === selectedIndex}
                    leftOut={editMap.get(card.id)?.deleted === true}
                    onPick={pickFromList}
                  />
                ))}
              </ul>
              <p className={styles.loadedNote}>
                {t('apkg.cardsLoaded', {
                  loaded: loadedCount,
                  total: listTotal,
                })}
              </p>
            </div>
          )}
          <div
            ref={sentinelRef}
            className={styles.sentinel}
            aria-hidden="true"
          />
          {stream.isFetchingNextPage && (
            <div className={styles.loadingRow}>
              {t('apkg.loadingMoreCards')}
            </div>
          )}
        </div>

        {selectedCard != null && (
          <section
            ref={detailRef}
            tabIndex={-1}
            className={
              sideBySide
                ? `${styles.detail} ${styles.detailSticky}`
                : styles.detail
            }
            aria-label={t('apkg.selectedCard')}
          >
            <div className={styles.detailBar}>
              <span className={styles.countValue}>
                {t('apkg.position', {
                  position: selectedIndex + 1,
                  total: listTotal,
                })}
              </span>
              <div className={styles.stepButtons}>
                <button
                  type="button"
                  className={styles.stepButton}
                  aria-label={t('apkg.previousCard')}
                  disabled={selectedIndex === 0}
                  onClick={() => selectAt(selectedIndex - 1)}
                >
                  <svg
                    aria-hidden="true"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="m14 7-5 5 5 5" />
                  </svg>
                </button>
                <button
                  type="button"
                  className={styles.stepButton}
                  aria-label={t('apkg.nextCard')}
                  disabled={atLoadedEnd && !stream.hasNextPage}
                  onClick={stepNext}
                >
                  <svg
                    aria-hidden="true"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="m10 7 5 5-5 5" />
                  </svg>
                </button>
              </div>
            </div>
            {selectedLeftOut && (
              <p className={styles.leftOutNotice} role="status">
                {t('apkg.leftOutNotice')}
              </p>
            )}
            <CardFrame
              key={selectedCard.id}
              card={selectedCard}
              editState={editMap.get(selectedCard.id)}
              onEdit={handleEdit}
              isEditable={isApkgKey}
              initialSide="back"
            />
            {isApkgKey && (
              <p className={styles.detailNote}>{t('apkg.editsNote')}</p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

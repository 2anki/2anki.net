import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useSearchParams, Link, useNavigate } from 'react-router-dom';

import useUploads from './hooks/useUploads';
import useJobs from './hooks/useJobs';
import useDropboxUploads from './hooks/useDropboxUploads';
import useGoogleDriveUploads from './hooks/useGoogleDriveUploads';
import type { DeleteResult } from './hooks/attemptDelete';
import { SkeletonList } from '../../components/Skeleton/Skeleton';
import { EmptyDownloadsSection } from './components/EmptyDownloadsSection';
import { FirstDeckGuide } from './components/FirstDeckGuide';
import { redirectOnError } from '../../components/shared/redirectOnError';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import { toDeckRows, DeckRow } from './helpers/toDeckRows';
import { selectableDeck } from './helpers/selectableDeck';
import { useDeckSelection } from './hooks/useDeckSelection';
import { DeckSelectionBar } from './components/DeckSelection/DeckSelectionBar';
import {
  SelectAllHeader,
  SelectDeckCell,
} from './components/DeckSelection/SelectDeckCell';
import { getDistance } from '../../lib/getDistance';
import DownloadIcon from '../../components/icons/DownloadIcon';
import EyeIcon from '../../components/icons/EyeIcon';
import TrashIcon from '../../components/icons/TrashIcon';
import { StatusTag, JobStatus } from './components/ListJobs/StatusTag';
import { StepIndicator } from '../../components/StepIndicator/StepIndicator';
import { jobStepFromStatus } from '../../components/StepIndicator/jobStepFromStatus';
import SendToAnkifyButton from './components/SendToAnkifyButton';
import { ConfirmDeleteButton } from './components/ConfirmDeleteButton';
import { parseMonthlyLimitPartialPayload } from './helpers/parseMonthlyLimitPartialPayload';
import {
  DeckFeedbackPrompt,
  type DeckFeedbackContext,
} from './components/DeckFeedbackPrompt';
import { useActiveShares } from './hooks/useActiveShares';
import { useHeardAboutAsk } from './hooks/useHeardAboutAsk';
import { HeardAboutPrompt } from './components/HeardAboutPrompt';
import { fireAnalyticsEvent } from '../../lib/analytics/fireAnalyticsEvent';
import { track } from '../../lib/analytics/track';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import type JobResponse from '@server/types/JobResponse';
import type { RescueCandidate } from '../../lib/upload/isRescueCandidate';
import {
  rescueStatusFromResponse,
  type RescueStatus,
} from './helpers/rescueStatus';
import {
  ThinDeckNotice,
  shouldShowThinDeckNotice,
} from './components/ThinDeckNotice';
import { EmptyBackNotice } from './components/EmptyBackNotice';
import { SkippedAiFilesNotice } from './components/SkippedAiFilesNotice';
import { AiGiftFeedback } from '../../components/AiGift/AiGiftFeedback';
import { CherrySkippedNotice } from './components/CherrySkippedNotice';
import { ImageDropNotice } from './components/ImageDropNotice';
import { PartialDeckNotice } from './components/PartialDeckNotice';
import { parseDroppedAssetsPayload } from './helpers/parseDroppedAssetsPayload';
import { parseOversizedAssetsPayload } from './helpers/parseOversizedAssetsPayload';
import { hasTruncationSignal } from './helpers/hasTruncationSignal';
import { NotionColumnMappingModal } from '../../components/NotionColumnMappingModal/NotionColumnMappingModal';
import {
  parseAmbiguousColumnsPayload,
  type FieldMapping,
} from '../../lib/fieldMapping/types';
import { ConversionResult } from './components/ConversionResult/ConversionResult';
import { ProducerPrompt } from './components/ProducerPrompt';
import { ConversionReportModal } from './components/ConversionReportModal/ConversionReportModal';
import { getThinDeckSignal } from './helpers/getThinDeckSignal';
import { parseMonthlyLimitPayload } from './components/ConversionResult/parseMonthlyLimitPayload';
import { notionLinkWithoutTitle } from '../../lib/notion/notionLinkWithoutTitle';
import { UserNotice } from '../../lib/errors/UserNotice';
import {
  isOneAtATimeRefusalResponse,
  ONE_AT_A_TIME_NOTICE_KEY,
} from '../../lib/limits/oneAtATimeRefusal';
import styles from './DownloadsPage.module.css';
import sharedStyles from '../../styles/shared.module.css';

interface DownloadsPageProps {
  setError: ErrorHandlerType;
}

type FilterValue =
  | 'all'
  | 'ready'
  | 'in-progress'
  | 'failed'
  | 'dropbox'
  | 'drive';

const VALID_FILTERS = new Set<FilterValue>([
  'all',
  'ready',
  'in-progress',
  'failed',
  'dropbox',
  'drive',
]);
const APKG_PATTERN = /\.apkg$/i;
const NOTION_HTML_NO_FOLDER_REASON = 'notion_html_no_folder';
const PLAIN_TEXT_FALLBACK_REASON = 'plain_text_fallback';

function explainsImageDrop(reason: string | null | undefined): boolean {
  return (
    reason === NOTION_HTML_NO_FOLDER_REASON ||
    reason === PLAIN_TEXT_FALLBACK_REASON
  );
}
const EMPTY_DECK_REASON_PREFIX = 'No cards in this deck yet.';
const ACTIVE_STATUSES = new Set(['done', 'failed', 'cancelled', 'interrupted']);

function isEmptyDeckReason(reason: string | null): boolean {
  return reason != null && reason.startsWith(EMPTY_DECK_REASON_PREFIX);
}

function isActiveJob(status: string): boolean {
  return !ACTIVE_STATUSES.has(status);
}

function isFailedJob(status: string): boolean {
  return ['failed', 'cancelled', 'interrupted'].includes(status);
}

function isDoneJob(status: string): boolean {
  return status === 'done';
}

function isGeneratingStatus(status: string): boolean {
  return (
    status === 'step2_creating_flashcards' ||
    /^claude:chunk:\d+:\d+$/.test(status)
  );
}

function isStoppableStatus(status: string): boolean {
  return status !== 'started' && !status.startsWith('step');
}

function isCutDeckRow(row: DeckRow): boolean {
  if (row.kind === 'job')
    return parseMonthlyLimitPartialPayload(row.job) != null;
  if (row.kind === 'file') return (row.upload.cards_held_back ?? 0) > 0;
  return false;
}

function feedbackContextForRow(row: DeckRow): DeckFeedbackContext {
  const conversion = {
    inputFormat: row.source,
    fileFormat: row.source === 'notion' ? 'notion' : null,
    outcome: 'success' as const,
  };
  if (row.kind === 'job') {
    return { jobId: row.job.id, ...conversion };
  }
  if (row.kind === 'file') {
    const uploadId = Number(row.upload.id);
    return {
      uploadId: Number.isInteger(uploadId) ? uploadId : null,
      ...conversion,
    };
  }
  return conversion;
}

function feedbackKeyForRow(row: DeckRow): string {
  if (row.kind === 'job') return `job-${row.job.id}`;
  return `${row.kind}-${row.upload.id}`;
}

function getSourceLabel(source: DeckRow['source'], t: TFunction): string {
  switch (source) {
    case 'notion':
      return t('downloads.source.notion');
    case 'upload':
      return t('downloads.source.upload');
    case 'mcp':
      return t('downloads.source.mcp');
    case 'app':
      return t('downloads.source.app');
    case 'dropbox':
      return t('downloads.source.dropbox');
    case 'drive':
      return t('downloads.source.drive');
    case 'mindmap':
      return t('downloads.source.mindmap');
  }
}

function applyFilter(rows: DeckRow[], filter: FilterValue): DeckRow[] {
  switch (filter) {
    case 'all':
      return rows;
    case 'ready':
      return rows.filter((r) => {
        if (r.kind === 'job') return isDoneJob(r.job.status);
        return true;
      });
    case 'in-progress':
      return rows.filter((r) => r.kind === 'job' && isActiveJob(r.job.status));
    case 'failed':
      return rows.filter((r) => r.kind === 'job' && isFailedJob(r.job.status));
    case 'dropbox':
      return rows.filter((r) => r.source === 'dropbox');
    case 'drive':
      return rows.filter((r) => r.source === 'drive');
  }
}

interface RenderJobStatusOptions {
  job: JobResponse;
  isExpanded: boolean;
  onToggle: () => void;
}

export function rowNameId(kind: string, id: string | number): string {
  return `downloads-row-name-${kind}-${String(id).replaceAll(/[^A-Za-z0-9_-]/g, '_')}`;
}

function selectRowNameId(row: DeckRow): string {
  switch (row.kind) {
    case 'job':
      return rowNameId('job', row.job.id);
    case 'file':
      return rowNameId('upload', row.upload.id);
    default:
      return rowNameId(row.kind, row.upload.id);
  }
}

export function renderJobStatusCell(
  j: JobResponse,
  t: TFunction,
  onDownload?: () => void
) {
  if (isDoneJob(j.status)) {
    if (j.type === 'apkg_import') {
      let notionUrl: string | null = null;
      try {
        const parsed = JSON.parse(j.job_reason_failure ?? '');
        notionUrl = parsed.notion_page_url ?? null;
      } catch {
        /* not JSON */
      }
      return notionUrl == null ? (
        <span>{t('downloads.done')}</span>
      ) : (
        <a
          href={notionLinkWithoutTitle(notionUrl) ?? notionUrl}
          data-hj-suppress
          target="_blank"
          rel="noopener noreferrer"
          className={styles.downloadButton}
        >
          {t('downloads.openInNotion')}
        </a>
      );
    }
    if (j.download_key != null) {
      return (
        <a
          href={`/api/download/u/${j.download_key}`}
          className={styles.downloadAction}
          aria-label={t('downloads.actions.download')}
          aria-describedby={rowNameId('job', j.id)}
          title={t('downloads.actions.download')}
          onClick={() => {
            onDownload?.();
            fireAnalyticsEvent('deck_downloaded');
            track('deck_downloaded');
          }}
        >
          <DownloadIcon width={16} height={16} />
        </a>
      );
    }
    return null;
  }
  if (isFailedJob(j.status)) {
    return <StatusTag status={j.status as JobStatus} />;
  }
  if (j.status === 'stale') {
    return <StatusTag status={j.status as JobStatus} />;
  }
  const { step, substep } = jobStepFromStatus(j.status);
  return <StepIndicator currentStep={step} substep={substep} compact />;
}

function getFailureToggleLabel(
  isMonthlyLimit: boolean,
  isExpanded: boolean,
  t: TFunction
): string {
  if (isMonthlyLimit) {
    return isExpanded
      ? t('downloads.toggle.collapseLimit')
      : t('downloads.toggle.showLimit');
  }
  return isExpanded
    ? t('downloads.toggle.collapseFailure')
    : t('downloads.toggle.showFailure');
}

function renderJobStatusWithToggle(
  { job, isExpanded, onToggle }: RenderJobStatusOptions,
  t: TFunction
) {
  if (isFailedJob(job.status)) {
    if (isEmptyDeckReason(job.job_reason_failure)) {
      return <StatusTag status={job.status as JobStatus} />;
    }
    const isMonthlyLimit =
      parseMonthlyLimitPayload(job.job_reason_failure) != null;
    return (
      <button
        type="button"
        className={styles.statusToggle}
        onClick={onToggle}
        aria-label={getFailureToggleLabel(isMonthlyLimit, isExpanded, t)}
        aria-expanded={isExpanded}
      >
        {isMonthlyLimit ? (
          <span className={sharedStyles.badge}>
            {t('downloads.badge.monthlyLimitReached')}
          </span>
        ) : (
          <StatusTag status={job.status as JobStatus} />
        )}
        <span
          className={`${styles.statusChevron} ${isExpanded ? styles.statusChevronExpanded : ''}`}
        >
          ▾
        </span>
      </button>
    );
  }
  return renderJobStatusCell(job, t);
}

const NOTION_TOKEN_EXPIRED_REASON = 'notion_token_expired';

function isNotionTokenExpired(
  source: DeckRow['source'],
  reason: string | null
): boolean {
  return source === 'notion' && reason === NOTION_TOKEN_EXPIRED_REASON;
}

interface FailurePanelRescue {
  candidates: RescueCandidate[] | undefined;
  onRescue: (candidate: RescueCandidate) => void;
  status: RescueStatus | null;
}

function renderFailurePanelContent(
  source: DeckRow['source'],
  reason: string,
  onMapColumns: () => void,
  rescue: FailurePanelRescue
): ReactNode {
  const monthlyLimit = parseMonthlyLimitPayload(reason);
  if (monthlyLimit != null) {
    return (
      <ConversionResult
        variant="paywalled"
        title={null}
        limit={monthlyLimit.limit}
        cardsUsed={monthlyLimit.cards_used}
        resetOn={monthlyLimit.reset_on}
        deckCap={monthlyLimit.deck_cap ?? null}
      />
    );
  }
  return (
    <ConversionResult
      variant="failed"
      title={null}
      failureReason={reason}
      source={source === 'notion' ? 'notion' : 'upload'}
      onMapColumns={onMapColumns}
      rescue={rescue.candidates}
      onRescue={rescue.onRescue}
      rescueStatus={rescue.status}
    />
  );
}

function formatUpdatedLabel(lastFetchedAt: Date | null, t: TFunction): string {
  if (lastFetchedAt == null) return '';
  return t('downloads.updatedRelative', {
    time: getDistance(lastFetchedAt),
  });
}

function FilterChip({
  label,
  value,
  active,
  onSelect,
}: {
  label: string;
  value: FilterValue;
  active: boolean;
  onSelect: (v: FilterValue) => void;
}) {
  return (
    <button
      type="button"
      className={styles.filter}
      onClick={() => onSelect(value)}
      aria-pressed={active}
    >
      {label}
    </button>
  );
}

export function DownloadsPage({ setError }: Readonly<DownloadsPageProps>) {
  const { t } = useTranslation();
  const backend = get2ankiApi();
  const { deleteUpload, loading, uploads, error, refreshUploads } =
    useUploads(backend);
  const { jobs, deleteJob, restartJob, refreshJobs, lastFetchedAt, restartUi } =
    useJobs(backend, setError);
  const { uploads: dropboxUploads, deleteUpload: deleteDropboxUpload } =
    useDropboxUploads(backend);
  const { uploads: googleDriveUploads, deleteUpload: deleteGoogleDriveUpload } =
    useGoogleDriveUploads(backend);
  const [failedDeletesSinceLastSuccess, setFailedDeletesSinceLastSuccess] =
    useState(0);
  const hasFailedDelete = failedDeletesSinceLastSuccess > 0;
  const deleteFailedAlertRef = useRef<HTMLDivElement>(null);
  const deckTableRef = useRef<HTMLTableElement>(null);
  const recordDeleteResult = (result: DeleteResult) => {
    if (result === 'deleted') {
      setFailedDeletesSinceLastSuccess(0);
    } else if (result === 'failed') {
      setFailedDeletesSinceLastSuccess((count) => count + 1);
    }
  };

  useEffect(() => {
    if (failedDeletesSinceLastSuccess === 0) return;
    deleteFailedAlertRef.current?.scrollIntoView?.({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [failedDeletesSinceLastSuccess]);
  const activeShares = useActiveShares();
  const sharedKeySet = new Set(activeShares.map((s) => s.upload_key));

  const [searchParams, setSearchParams] = useSearchParams();
  const [showVerifiedBanner, setShowVerifiedBanner] = useState(
    searchParams.get('verified') === '1'
  );
  const [showBuildingBanner] = useState(searchParams.get('started') === '1');
  const [expandedFailureJobId, setExpandedFailureJobId] = useState<
    number | string | null
  >(null);
  const [limitPanelCollapsed, setLimitPanelCollapsed] = useState(false);
  const [mappingModalJob, setMappingModalJob] = useState<JobResponse | null>(
    null
  );
  const [reportModalJob, setReportModalJob] = useState<JobResponse | null>(
    null
  );
  const [rescueState, setRescueState] = useState<{
    jobId: JobResponse['id'];
    status: RescueStatus;
  } | null>(null);
  const [hasDownloaded, setHasDownloaded] = useState(false);
  const [downloadedCutDeck, setDownloadedCutDeck] = useState(false);
  const [ratedDeck, setRatedDeck] = useState<
    { key: string; context: DeckFeedbackContext } | undefined
  >(undefined);
  const deckFeedbackInProgress = useRef(false);
  const pageViewTracked = useRef(false);
  const navigate = useNavigate();
  const heardAboutAsk = useHeardAboutAsk();
  const { data: userLocals } = useUserLocals();
  const firstDeckGuideOn = userLocals?.features?.firstDeckGuide === true;

  useEffect(() => {
    if (pageViewTracked.current) return;
    pageViewTracked.current = true;
    track('downloads_page_viewed');
  }, []);

  const rawFilter = searchParams.get('filter') ?? 'all';
  const activeFilter: FilterValue = VALID_FILTERS.has(rawFilter as FilterValue)
    ? (rawFilter as FilterValue)
    : 'all';

  useEffect(() => {
    if (searchParams.get('started') !== '1') return;
    const params = new URLSearchParams(searchParams);
    params.delete('started');
    setSearchParams(params, { replace: true });
  }, []);

  useEffect(() => {
    if (searchParams.get('verified') !== '1') return;
    const params = new URLSearchParams(searchParams);
    params.delete('verified');
    setSearchParams(params, { replace: true });
    const timer = setTimeout(() => setShowVerifiedBanner(false), 6000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const failedJobs = jobs.filter((j) => isFailedJob(j.status));
    if (failedJobs.length === 0) return;

    const now = new Date();
    const tenMinutesAgo = new Date(now.getTime() - 10 * 60 * 1000);

    const recentFailedJob = failedJobs
      .filter((j) => {
        if (j.last_edited_time == null) return false;
        const lastEditedDate = new Date(j.last_edited_time);
        return lastEditedDate >= tenMinutesAgo;
      })
      .sort((a, b) => {
        const dateA = new Date(a.last_edited_time!).getTime();
        const dateB = new Date(b.last_edited_time!).getTime();
        return dateB - dateA;
      })[0];

    if (recentFailedJob != null) {
      setExpandedFailureJobId(recentFailedJob.id);
    }
  }, [jobs]);

  useEffect(() => {
    if (limitPanelCollapsed) return;
    const limitJob = jobs.find(
      (j) =>
        isFailedJob(j.status) &&
        parseMonthlyLimitPayload(j.job_reason_failure) != null
    );
    if (limitJob == null) return;
    setExpandedFailureJobId((current) => current ?? limitJob.id);
  }, [jobs, limitPanelCollapsed]);

  const setFilter = (value: FilterValue) => {
    const params = new URLSearchParams(searchParams);
    if (value === 'all') {
      params.delete('filter');
    } else {
      params.set('filter', value);
    }
    setSearchParams(params, { replace: true });
  };

  const handleMappingSubmit = useCallback(
    async (mapping: FieldMapping) => {
      if (mappingModalJob == null) return;
      setMappingModalJob(null);
      const response = await backend.convert(
        mappingModalJob.object_id,
        mappingModalJob.type,
        mappingModalJob.title,
        mapping
      );
      track('notion_column_mapping_submitted');
      if (await isOneAtATimeRefusalResponse(response)) {
        setError(new UserNotice(t(ONE_AT_A_TIME_NOTICE_KEY)));
      }
      await refreshJobs();
    },
    [mappingModalJob, backend, refreshJobs, setError, t]
  );

  const handleRescueChoice = async (
    job: JobResponse,
    candidate: RescueCandidate
  ) => {
    if (rescueState?.status.kind === 'building') return;
    setRescueState({ jobId: job.id, status: { kind: 'building' } });
    track('notion_rescue_chosen', {
      rule: candidate.rule,
      cards: candidate.cards,
    });
    let next: RescueStatus | null;
    try {
      const response = await backend.convert(
        job.object_id,
        job.type,
        job.title,
        undefined,
        candidate.rule
      );
      next = await rescueStatusFromResponse(response);
    } catch {
      next = { kind: 'failed' };
    }
    if (next == null) {
      await refreshJobs();
      setRescueState(null);
      return;
    }
    setRescueState({ jobId: job.id, status: next });
  };

  const activeJobs = jobs.filter((j) => isActiveJob(j.status));
  const askAfterDownload = hasDownloaded && !downloadedCutDeck;
  const showHeardAbout = askAfterDownload && heardAboutAsk === 'ask';
  const showDeckFeedback = askAfterDownload && heardAboutAsk === 'skip';

  const markDownloaded = (row: DeckRow) => {
    if (deckFeedbackInProgress.current) return;
    setHasDownloaded(true);
    setDownloadedCutDeck(isCutDeckRow(row));
    setRatedDeck({
      key: feedbackKeyForRow(row),
      context: feedbackContextForRow(row),
    });
  };

  const handleDeleteJob = async (id: Parameters<typeof deleteJob>[0]) => {
    const job = jobs.find((j) => j.id === id);
    if (job != null && isGeneratingStatus(job.status)) {
      track('cancel_during_generating');
    }
    if (await deleteJob(id)) {
      setFailedDeletesSinceLastSuccess(0);
    }
    await refreshUploads();
  };

  const handleDeleteUpload = async (key: string) => {
    recordDeleteResult(await deleteUpload(key));
    await refreshJobs();
  };

  const handleDeleteDropboxUpload = async (id: number) => {
    recordDeleteResult(await deleteDropboxUpload(id));
  };

  const handleDeleteGoogleDriveUpload = async (id: string) => {
    recordDeleteResult(await deleteGoogleDriveUpload(id));
  };

  const allRows = useMemo(
    () => toDeckRows(jobs, uploads ?? [], dropboxUploads, googleDriveUploads),
    [jobs, uploads, dropboxUploads, googleDriveUploads]
  );
  const filteredRows = useMemo(
    () => applyFilter(allRows, activeFilter),
    [allRows, activeFilter]
  );
  const selection = useDeckSelection(allRows, filteredRows);

  if (error) {
    redirectOnError(error);
    return null;
  }

  const totalCount = allRows.length;
  const hasActiveJobs = activeJobs.length > 0;
  const isGloballyEmpty = totalCount === 0 && !hasActiveJobs;
  const showsEmptyState = isGloballyEmpty && activeFilter === 'all';
  const columnCount = selection.enabled ? 5 : 4;
  const renderSelectCell = (row: DeckRow) => {
    if (!selection.enabled) return null;
    const deck = selectableDeck(row);
    return (
      <SelectDeckCell
        deck={deck}
        nameId={selectRowNameId(row)}
        checked={deck != null && selection.isSelected(deck.key)}
        disabled={!selection.canSelectMore}
        onToggle={selection.toggle}
      />
    );
  };

  return (
    <div className={sharedStyles.page}>
      {showVerifiedBanner && (
        <div
          className={sharedStyles.alertSuccess}
          role="status"
          aria-live="polite"
        >
          {t('downloads.emailVerified')}
        </div>
      )}
      {showBuildingBanner && hasActiveJobs && (
        <div
          className={sharedStyles.alertSuccess}
          role="status"
          aria-live="polite"
        >
          {t('downloads.building')}
        </div>
      )}
      <div className={sharedStyles.pageHeader}>
        <h1 className={sharedStyles.title}>{t('downloads.title')}</h1>
        <p className={sharedStyles.subtitle}>{t('downloads.subtitle')}</p>
      </div>
      {hasFailedDelete && (
        <div
          ref={deleteFailedAlertRef}
          className={`${sharedStyles.alertDanger} ${styles.deleteFailed}`}
          role="alert"
        >
          {t('downloads.deleteFailed')}
        </div>
      )}
      {!loading && !hasActiveJobs && <AiGiftFeedback />}

      {loading ? (
        <SkeletonList count={4} />
      ) : (
        <>
          {firstDeckGuideOn && showsEmptyState ? (
            <FirstDeckGuide />
          ) : (
            <EmptyDownloadsSection isEmpty={showsEmptyState} />
          )}

          {(!isGloballyEmpty || activeFilter !== 'all') && (
            <div className={styles.section}>
              <div
                className={styles.filters}
                role="group"
                aria-label={t('downloads.title')}
              >
                <FilterChip
                  label={t('downloads.filters.all')}
                  value="all"
                  active={activeFilter === 'all'}
                  onSelect={setFilter}
                />
                <FilterChip
                  label={t('downloads.filters.ready')}
                  value="ready"
                  active={activeFilter === 'ready'}
                  onSelect={setFilter}
                />
                <FilterChip
                  label={t('downloads.filters.inProgress')}
                  value="in-progress"
                  active={activeFilter === 'in-progress'}
                  onSelect={setFilter}
                />
                <FilterChip
                  label={t('downloads.filters.failed')}
                  value="failed"
                  active={activeFilter === 'failed'}
                  onSelect={setFilter}
                />
                {(dropboxUploads.length > 0 || activeFilter === 'dropbox') && (
                  <FilterChip
                    label={t('downloads.filters.fromDropbox')}
                    value="dropbox"
                    active={activeFilter === 'dropbox'}
                    onSelect={setFilter}
                  />
                )}
                {(googleDriveUploads.length > 0 ||
                  activeFilter === 'drive') && (
                  <FilterChip
                    label={t('downloads.filters.fromDrive')}
                    value="drive"
                    active={activeFilter === 'drive'}
                    onSelect={setFilter}
                  />
                )}
              </div>

              <div className={styles.card}>
                <div style={{ overflowX: 'auto' }}>
                  <table
                    ref={deckTableRef}
                    tabIndex={-1}
                    role="table"
                    aria-label={t('downloads.title')}
                    className={`${styles.table} ${styles.deckTable} ${selection.enabled ? styles.deckTableSelectable : ''}`}
                  >
                    <thead role="rowgroup">
                      <tr role="row">
                        {selection.enabled && (
                          <SelectAllHeader
                            state={selection.selectAllState}
                            disabled={selection.selectAllDisabled}
                            onToggle={selection.toggleAll}
                          />
                        )}
                        <th scope="col" role="columnheader">
                          {t('downloads.columns.name')}
                        </th>
                        <th scope="col" role="columnheader">
                          {t('downloads.columns.source')}
                        </th>
                        <th scope="col" role="columnheader">
                          {t('downloads.columns.created')}
                        </th>
                        <th
                          scope="col"
                          role="columnheader"
                          className={sharedStyles.actionColumnWide}
                        >
                          {t('downloads.columns.actions')}
                        </th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup" translate="no">
                      {filteredRows.length === 0 && (
                        <tr role="row">
                          <td
                            role="cell"
                            colSpan={columnCount}
                            style={{
                              textAlign: 'center',
                              color: 'var(--color-text-secondary)',
                              padding: '2rem 1rem',
                            }}
                          >
                            {t('downloads.noMatch')}
                          </td>
                        </tr>
                      )}
                      {filteredRows.map((row) => {
                        if (row.kind === 'job') {
                          const isExpanded =
                            expandedFailureJobId === row.job.id;
                          const isFailed = isFailedJob(row.job.status);
                          const isNotionDoneRow =
                            !isFailed &&
                            isDoneJob(row.job.status) &&
                            (row.job.type === 'page' ||
                              row.job.type === 'database');
                          const { candidateSkips, reason: thinDeckReason } =
                            getThinDeckSignal(row.job);
                          const droppedAssetCount = isNotionDoneRow
                            ? (parseDroppedAssetsPayload(row.job) ?? 0)
                            : 0;
                          const oversizedAssetCount = isNotionDoneRow
                            ? parseOversizedAssetsPayload(row.job)
                            : 0;
                          const isTruncatedRow =
                            isNotionDoneRow && hasTruncationSignal(row.job);
                          const conversionNoticeKey = `job:${row.job.id}:${row.job.upload_id ?? 'none'}`;
                          const isMonthlyLimitRow =
                            isFailed &&
                            parseMonthlyLimitPayload(
                              row.job.job_reason_failure
                            ) != null;
                          const toggleFailurePanel = () => {
                            if (isMonthlyLimitRow && isExpanded) {
                              setLimitPanelCollapsed(true);
                            }
                            setExpandedFailureJobId(
                              isExpanded ? null : row.job.id
                            );
                          };

                          return (
                            <Fragment key={`job-${row.job.id}`}>
                              <tr
                                role="row"
                                className={isFailed ? styles.failedRow : ''}
                              >
                                {renderSelectCell(row)}
                                <td role="cell">
                                  <span
                                    id={rowNameId('job', row.job.id)}
                                    data-hj-suppress
                                    className={styles.fileName}
                                  >
                                    {row.job.title ?? '—'}
                                  </span>
                                </td>
                                <td role="cell">
                                  <span className={sharedStyles.badge}>
                                    {row.source === 'upload' &&
                                    row.job.type === 'claude'
                                      ? t('downloads.badge.writtenWithClaude')
                                      : getSourceLabel(row.source, t)}
                                  </span>
                                </td>
                                <td role="cell">
                                  {row.job.created_at != null && (
                                    <span className={styles.timeAgo}>
                                      {getDistance(row.job.created_at)}
                                    </span>
                                  )}
                                </td>
                                <td role="cell">
                                  <div className={styles.actions}>
                                    {isFailed ? (
                                      renderJobStatusWithToggle(
                                        {
                                          job: row.job,
                                          isExpanded,
                                          onToggle: toggleFailurePanel,
                                        },
                                        t
                                      )
                                    ) : (
                                      <>
                                        {renderJobStatusCell(row.job, t, () =>
                                          markDownloaded(row)
                                        )}
                                        {isNotionDoneRow && (
                                          <button
                                            type="button"
                                            className={styles.reportLink}
                                            aria-describedby={rowNameId(
                                              'job',
                                              row.job.id
                                            )}
                                            aria-haspopup="dialog"
                                            onClick={() =>
                                              setReportModalJob(row.job)
                                            }
                                          >
                                            {t('downloadsx:report.link')}
                                            {candidateSkips > 0 && (
                                              <>
                                                {' '}
                                                <span
                                                  className={
                                                    sharedStyles.badgeWarning
                                                  }
                                                >
                                                  {t(
                                                    'downloadsx:report.skipped',
                                                    {
                                                      count: candidateSkips,
                                                    }
                                                  )}
                                                </span>
                                              </>
                                            )}
                                          </button>
                                        )}
                                      </>
                                    )}
                                    <div className={styles.secondaryActions}>
                                      {isDoneJob(row.job.status) &&
                                        row.job.download_key != null &&
                                        APKG_PATTERN.test(
                                          row.job.download_key
                                        ) && (
                                          <Link
                                            to={`/preview/apkg/${encodeURIComponent(row.job.download_key)}`}
                                            className={styles.iconButton}
                                            aria-label={t(
                                              'downloads.actions.preview'
                                            )}
                                            aria-describedby={rowNameId(
                                              'job',
                                              row.job.id
                                            )}
                                            title={t(
                                              'downloads.actions.preview'
                                            )}
                                          >
                                            <EyeIcon width={16} height={16} />
                                          </Link>
                                        )}
                                      {(row.source === 'notion' ||
                                        row.source === 'mcp') &&
                                        isDoneJob(row.job.status) &&
                                        row.job.upload_id != null && (
                                          <SendToAnkifyButton
                                            uploadId={row.job.upload_id}
                                            describedBy={rowNameId(
                                              'job',
                                              row.job.id
                                            )}
                                          />
                                        )}
                                      {isFailed &&
                                        row.job.restartable &&
                                        !restartUi[row.job.object_id]
                                          ?.exhausted &&
                                        !restartUi[row.job.object_id]
                                          ?.expired &&
                                        !isNotionTokenExpired(
                                          row.source,
                                          row.job.job_reason_failure
                                        ) && (
                                          <button
                                            type="button"
                                            onClick={() => restartJob(row.job)}
                                            aria-describedby={rowNameId(
                                              'job',
                                              row.job.id
                                            )}
                                            className={styles.iconButton}
                                            disabled={
                                              restartUi[row.job.object_id]
                                                ?.inFlight
                                            }
                                            aria-label={
                                              restartUi[row.job.object_id]
                                                ?.inFlight
                                                ? t(
                                                    'downloads.actions.restarting'
                                                  )
                                                : t(
                                                    'downloads.actions.restartJob'
                                                  )
                                            }
                                            title={
                                              restartUi[row.job.object_id]
                                                ?.inFlight
                                                ? t(
                                                    'downloads.actions.restarting'
                                                  )
                                                : t('downloads.actions.restart')
                                            }
                                          >
                                            ↺
                                          </button>
                                        )}
                                      {isStoppableStatus(row.job.status) &&
                                        (isFailed ||
                                          isDoneJob(row.job.status)) && (
                                          <ConfirmDeleteButton
                                            onConfirm={() =>
                                              handleDeleteJob(row.job.id)
                                            }
                                            label={t(
                                              'downloads.actions.delete'
                                            )}
                                            describedBy={rowNameId(
                                              'job',
                                              row.job.id
                                            )}
                                            title={t(
                                              'downloads.actions.delete'
                                            )}
                                          />
                                        )}
                                      {isStoppableStatus(row.job.status) &&
                                        !isFailed &&
                                        !isDoneJob(row.job.status) && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleDeleteJob(row.job.id)
                                            }
                                            className={`${styles.iconButton} ${styles.iconButtonDanger}`}
                                            aria-label={t(
                                              'downloads.actions.cancel'
                                            )}
                                            aria-describedby={rowNameId(
                                              'job',
                                              row.job.id
                                            )}
                                            title={t(
                                              'downloads.actions.cancel'
                                            )}
                                          >
                                            <TrashIcon width={16} height={16} />
                                          </button>
                                        )}
                                      {!isStoppableStatus(row.job.status) && (
                                        <span className={styles.stopNote}>
                                          {t('downloads.actions.cannotStop')}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </td>
                              </tr>
                              {isNotionDoneRow &&
                                shouldShowThinDeckNotice(
                                  candidateSkips,
                                  row.job.card_count ?? 0
                                ) && (
                                  <tr
                                    role="row"
                                    key={`job-${row.job.id}-thin-deck`}
                                  >
                                    <td
                                      role="cell"
                                      colSpan={columnCount}
                                      className={styles.emptyTogglePanel}
                                    >
                                      <ThinDeckNotice
                                        reason={thinDeckReason}
                                        skipped={candidateSkips}
                                        cards={row.job.card_count ?? 0}
                                        onSeeReport={() =>
                                          setReportModalJob(row.job)
                                        }
                                        noticeKey={conversionNoticeKey}
                                      />
                                    </td>
                                  </tr>
                                )}
                              {isNotionDoneRow &&
                                (row.job.empty_back_count ?? 0) >= 1 &&
                                !shouldShowThinDeckNotice(
                                  candidateSkips,
                                  row.job.card_count ?? 0
                                ) && (
                                  <tr
                                    role="row"
                                    key={`job-${row.job.id}-empty-back`}
                                  >
                                    <td
                                      role="cell"
                                      colSpan={columnCount}
                                      className={styles.emptyTogglePanel}
                                    >
                                      <EmptyBackNotice
                                        count={row.job.empty_back_count ?? 0}
                                        source="notion"
                                        noticeKey={conversionNoticeKey}
                                      />
                                    </td>
                                  </tr>
                                )}
                              {isNotionDoneRow &&
                                (row.job.back_fetch_failed_count ?? 0) >= 1 && (
                                  <tr
                                    role="row"
                                    key={`job-${row.job.id}-back-fetch-failed`}
                                  >
                                    <td
                                      role="cell"
                                      colSpan={columnCount}
                                      className={styles.emptyTogglePanel}
                                    >
                                      <EmptyBackNotice
                                        count={
                                          row.job.back_fetch_failed_count ?? 0
                                        }
                                        source="notionNotLoaded"
                                        noticeKey={conversionNoticeKey}
                                      />
                                    </td>
                                  </tr>
                                )}
                              {isNotionDoneRow &&
                                (row.job.cherry_skipped_count ?? 0) >= 1 && (
                                  <tr
                                    role="row"
                                    key={`job-${row.job.id}-cherry-skipped`}
                                  >
                                    <td
                                      role="cell"
                                      colSpan={columnCount}
                                      className={styles.emptyTogglePanel}
                                    >
                                      <CherrySkippedNotice
                                        count={
                                          row.job.cherry_skipped_count ?? 0
                                        }
                                        noticeKey={conversionNoticeKey}
                                      />
                                    </td>
                                  </tr>
                                )}
                              {isTruncatedRow && (
                                <tr
                                  role="row"
                                  key={`job-${row.job.id}-partial`}
                                >
                                  <td
                                    role="cell"
                                    colSpan={columnCount}
                                    className={styles.emptyTogglePanel}
                                  >
                                    <PartialDeckNotice
                                      onSeeReport={() =>
                                        setReportModalJob(row.job)
                                      }
                                    />
                                  </td>
                                </tr>
                              )}
                              {droppedAssetCount > 0 && (
                                <tr
                                  role="row"
                                  key={`job-${row.job.id}-dropped-assets`}
                                >
                                  <td
                                    role="cell"
                                    colSpan={columnCount}
                                    className={styles.emptyTogglePanel}
                                  >
                                    <ImageDropNotice
                                      count={droppedAssetCount}
                                      tooLargeCount={oversizedAssetCount}
                                      source="notionAsset"
                                      surface="downloads_row"
                                      noticeKey={conversionNoticeKey}
                                    />
                                  </td>
                                </tr>
                              )}
                              {isFailed &&
                                (restartUi[row.job.object_id]?.exhausted ||
                                  restartUi[row.job.object_id]?.expired) && (
                                  <tr
                                    role="row"
                                    key={`job-${row.job.id}-restart-notice`}
                                  >
                                    <td
                                      role="cell"
                                      colSpan={columnCount}
                                      className={styles.failurePanel}
                                    >
                                      {restartUi[row.job.object_id]?.expired
                                        ? t('downloads.workspaceExpired')
                                        : t('downloads.restartExhausted')}{' '}
                                      <Link to="/upload/">
                                        {t('downloads.restartUploadAgain')}
                                      </Link>
                                      {restartUi[row.job.object_id]
                                        ?.exhausted && (
                                        <>
                                          {' · '}
                                          <a
                                            href={`mailto:support@2anki.net?subject=${encodeURIComponent(
                                              `Conversion keeps failing (job ${row.job.object_id})`
                                            )}`}
                                          >
                                            {t('downloads.emailSupport')}
                                          </a>
                                        </>
                                      )}
                                    </td>
                                  </tr>
                                )}
                              {isFailed &&
                                (isExpanded ||
                                  isEmptyDeckReason(
                                    row.job.job_reason_failure
                                  )) &&
                                row.job.job_reason_failure != null && (
                                  <tr
                                    role="row"
                                    key={`job-${row.job.id}-panel`}
                                  >
                                    <td
                                      role="cell"
                                      colSpan={columnCount}
                                      className={styles.failurePanel}
                                    >
                                      <div
                                        className={styles.failurePanelContent}
                                      >
                                        {renderFailurePanelContent(
                                          row.source,
                                          row.job.job_reason_failure,
                                          () => setMappingModalJob(row.job),
                                          {
                                            candidates:
                                              row.job.rescue_candidates,
                                            onRescue: (candidate) =>
                                              void handleRescueChoice(
                                                row.job,
                                                candidate
                                              ),
                                            status:
                                              rescueState?.jobId === row.job.id
                                                ? rescueState.status
                                                : null,
                                          }
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                            </Fragment>
                          );
                        }

                        if (row.kind === 'file') {
                          const u = row.upload;
                          const isShared = sharedKeySet.has(u.key);
                          const sharePreviewUrl = `/preview/apkg/${encodeURIComponent(u.key)}`;
                          return (
                            <Fragment key={`upload-${u.key}`}>
                              <tr role="row">
                                {renderSelectCell(row)}
                                <td role="cell">
                                  <span
                                    id={rowNameId('upload', u.id)}
                                    data-hj-suppress
                                    className={styles.fileName}
                                  >
                                    {u.filename}
                                  </span>
                                  {isShared && (
                                    <Link
                                      to={sharePreviewUrl}
                                      className={sharedStyles.badge}
                                      style={{
                                        marginInlineStart: '0.5rem',
                                        textDecoration: 'none',
                                      }}
                                      title={t('downloads.badge.sharedTooltip')}
                                    >
                                      {t('downloads.badge.shared')}
                                    </Link>
                                  )}
                                  {explainsImageDrop(row.imageDropReason) &&
                                    row.droppedImageCount > 0 && (
                                      <span
                                        className={sharedStyles.badgeWarning}
                                        style={{ marginInlineStart: '0.5rem' }}
                                      >
                                        {t('downloads.badge.imagesMissing')}
                                      </span>
                                    )}
                                </td>
                                <td role="cell">
                                  <span className={sharedStyles.badge}>
                                    {getSourceLabel(row.source, t)}
                                  </span>
                                </td>
                                <td role="cell">
                                  {u.created_at != null && (
                                    <span className={styles.timeAgo}>
                                      {getDistance(u.created_at)}
                                    </span>
                                  )}
                                </td>
                                <td role="cell">
                                  <div className={styles.actions}>
                                    <a
                                      href={`/api/download/u/${u.key}`}
                                      className={styles.downloadAction}
                                      aria-label={t(
                                        'downloads.actions.download'
                                      )}
                                      aria-describedby={rowNameId(
                                        'upload',
                                        u.id
                                      )}
                                      title={t('downloads.actions.download')}
                                      onClick={() => {
                                        markDownloaded(row);
                                        fireAnalyticsEvent('deck_downloaded');
                                        track('deck_downloaded');
                                      }}
                                    >
                                      <DownloadIcon width={16} height={16} />
                                    </a>
                                    <div className={styles.secondaryActions}>
                                      {APKG_PATTERN.test(u.key) && (
                                        <Link
                                          to={`/preview/apkg/${encodeURIComponent(u.key)}`}
                                          className={styles.iconButton}
                                          aria-label={t(
                                            'downloads.actions.preview'
                                          )}
                                          aria-describedby={rowNameId(
                                            'upload',
                                            u.id
                                          )}
                                          title={t('downloads.actions.preview')}
                                        >
                                          <EyeIcon width={16} height={16} />
                                        </Link>
                                      )}
                                      {APKG_PATTERN.test(u.key) && (
                                        <SendToAnkifyButton
                                          uploadId={u.id}
                                          describedBy={rowNameId(
                                            'upload',
                                            u.id
                                          )}
                                        />
                                      )}
                                      <ConfirmDeleteButton
                                        onConfirm={() =>
                                          handleDeleteUpload(u.key)
                                        }
                                        label={t('downloads.actions.delete')}
                                        describedBy={rowNameId('upload', u.id)}
                                        title={t('downloads.actions.delete')}
                                      />
                                    </div>
                                  </div>
                                </td>
                              </tr>
                              {explainsImageDrop(row.imageDropReason) &&
                                row.droppedImageCount > 0 && (
                                  <tr
                                    role="row"
                                    key={`upload-${u.key}-image-drop`}
                                  >
                                    <td
                                      role="cell"
                                      colSpan={columnCount}
                                      className={styles.emptyTogglePanel}
                                    >
                                      <ImageDropNotice
                                        count={row.droppedImageCount}
                                        source={
                                          row.imageDropReason ===
                                          PLAIN_TEXT_FALLBACK_REASON
                                            ? 'plainText'
                                            : 'notionHtml'
                                        }
                                        surface="downloads_row"
                                        noticeKey={`upload:${u.key}`}
                                      />
                                    </td>
                                  </tr>
                                )}
                              {row.emptyBackCount > 0 && (
                                <tr
                                  role="row"
                                  key={`upload-${u.key}-empty-back`}
                                >
                                  <td
                                    role="cell"
                                    colSpan={columnCount}
                                    className={styles.emptyTogglePanel}
                                  >
                                    <EmptyBackNotice
                                      count={row.emptyBackCount}
                                      surface="downloads_row"
                                      noticeKey={`upload:${u.key}`}
                                    />
                                  </td>
                                </tr>
                              )}
                              {row.skippedAiFiles.length > 0 && (
                                <tr
                                  role="row"
                                  key={`upload-${u.key}-skipped-ai-files`}
                                >
                                  <td
                                    role="cell"
                                    colSpan={columnCount}
                                    className={styles.emptyTogglePanel}
                                  >
                                    <SkippedAiFilesNotice
                                      files={row.skippedAiFiles}
                                    />
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        }

                        if (row.kind === 'dropbox') {
                          const d = row.upload;
                          return (
                            <tr role="row" key={`dropbox-${d.id}`}>
                              {renderSelectCell(row)}
                              <td role="cell">
                                <span
                                  id={rowNameId('dropbox', d.id)}
                                  data-hj-suppress
                                  className={styles.fileName}
                                >
                                  {d.name.length > 40
                                    ? `${d.name.slice(0, 40)}…`
                                    : d.name}
                                </span>
                              </td>
                              <td role="cell">
                                <span className={sharedStyles.badge}>
                                  {t('downloads.source.dropbox')}
                                </span>
                              </td>
                              <td role="cell">
                                {d.created_at != null && (
                                  <span className={styles.timeAgo}>
                                    {getDistance(d.created_at)}
                                  </span>
                                )}
                              </td>
                              <td role="cell">
                                <div className={styles.actions}>
                                  <div className={styles.secondaryActions}>
                                    <button
                                      type="button"
                                      className={`${styles.iconButton} ${styles.iconButtonDanger}`}
                                      onClick={() =>
                                        handleDeleteDropboxUpload(d.id)
                                      }
                                      aria-label={t('downloads.actions.remove')}
                                      aria-describedby={rowNameId(
                                        'dropbox',
                                        d.id
                                      )}
                                      title={t('downloads.actions.remove')}
                                    >
                                      <TrashIcon width={16} height={16} />
                                    </button>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          );
                        }

                        if (row.kind === 'drive') {
                          const g = row.upload;
                          return (
                            <tr role="row" key={`drive-${g.id}`}>
                              {renderSelectCell(row)}
                              <td role="cell">
                                <span
                                  id={rowNameId('drive', g.id)}
                                  data-hj-suppress
                                  className={styles.fileName}
                                >
                                  {g.name.length > 40
                                    ? `${g.name.slice(0, 40)}…`
                                    : g.name}
                                </span>
                              </td>
                              <td role="cell">
                                <span className={sharedStyles.badge}>
                                  {t('downloads.source.drive')}
                                </span>
                              </td>
                              <td role="cell">
                                {g.last_converted_at != null && (
                                  <span className={styles.timeAgo}>
                                    {getDistance(g.last_converted_at)}
                                  </span>
                                )}
                              </td>
                              <td role="cell">
                                <div className={styles.actions}>
                                  <div className={styles.secondaryActions}>
                                    <button
                                      type="button"
                                      className={`${styles.iconButton} ${styles.iconButtonDanger}`}
                                      onClick={() =>
                                        handleDeleteGoogleDriveUpload(g.id)
                                      }
                                      aria-label={t('downloads.actions.remove')}
                                      aria-describedby={rowNameId(
                                        'drive',
                                        g.id
                                      )}
                                      title={t('downloads.actions.remove')}
                                    >
                                      <TrashIcon width={16} height={16} />
                                    </button>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          );
                        }

                        return null;
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {hasDownloaded && (
                <div className={styles.makeAnotherDeck}>
                  <button
                    type="button"
                    className={sharedStyles.btnSecondary}
                    onClick={() => {
                      fireAnalyticsEvent('make_another_deck_clicked');
                      track('make_another_deck_clicked');
                      navigate('/upload/');
                    }}
                  >
                    {t('downloads.makeAnotherDeck')}
                  </button>
                </div>
              )}

              {showHeardAbout && <HeardAboutPrompt />}

              {showDeckFeedback && (
                <DeckFeedbackPrompt
                  key={ratedDeck?.key}
                  context={ratedDeck?.context}
                  onAnswerInProgressChange={(inProgress) => {
                    deckFeedbackInProgress.current = inProgress;
                  }}
                />
              )}

              <ProducerPrompt uploads={uploads ?? []} />

              <div
                style={{
                  textAlign: 'right',
                  marginTop: '0.5rem',
                  fontSize: 'var(--text-xs)',
                  color: 'var(--color-text-tertiary)',
                }}
              >
                {formatUpdatedLabel(lastFetchedAt, t)}
              </div>

              {selection.enabled && (
                <DeckSelectionBar
                  selected={selection.selectedDecks}
                  onClear={selection.clear}
                  focusAfterClose={deckTableRef}
                />
              )}
            </div>
          )}
        </>
      )}
      {reportModalJob != null && (
        <ConversionReportModal
          job={reportModalJob}
          onClose={() => setReportModalJob(null)}
        />
      )}
      {mappingModalJob != null &&
        (() => {
          const payload = parseAmbiguousColumnsPayload(
            mappingModalJob.job_reason_failure
          );
          if (payload == null) return null;
          return (
            <NotionColumnMappingModal
              isOpen
              columns={payload.columns}
              suggested={payload.suggested}
              onSubmit={handleMappingSubmit}
              onCancel={() => setMappingModalJob(null)}
            />
          );
        })()}
    </div>
  );
}

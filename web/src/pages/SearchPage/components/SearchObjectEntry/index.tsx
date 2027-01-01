import { Dispatch, SetStateAction, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ErrorHandlerType } from '../../../../components/errors/helpers/getErrorMessage';
import DotsHorizontal from '../../../../components/icons/DotsHorizontal';
import EyeIcon from '../../../../components/icons/EyeIcon';
import StarIcon from '../../../../components/icons/StarIcon';
import { get2ankiApi } from '../../../../lib/backend/get2ankiApi';
import { redirectToLogin } from '../../../../lib/backend/api';
import NotionObject from '../../../../lib/interfaces/NotionObject';
import { pageTitleState } from '../../../../lib/navigation/pageTitleState';
import {
  monthlyLimitCopy,
  monthlyLimitRefusalFromBody,
  type MonthlyLimitRefusal,
} from '../../../../lib/limits/monthlyLimitRefusal';
import { notionPageLink } from '../../../../lib/notion/notionLinkWithoutTitle';
import type {
  ConversionOutcome,
  FinishedJobStatus,
} from '../../helpers/useConversionJobs';
import { BlockIcon } from '../BlockIcon';
import styles from './SearchObjectEntry.module.css';

interface Props {
  isFavorite: boolean | undefined;
  favoriteResult?: NotionObject;
  previewOnly?: boolean;
  title: string;
  icon: string | undefined;
  url: string;
  id: string;
  type: string;
  setFavorites: Dispatch<SetStateAction<NotionObject[]>>;
  setError: ErrorHandlerType;
  onFavoriteChange?: (id: string, favorite: boolean) => void;
  conversionRunningElsewhere?: boolean;
  conversionOutcome?: ConversionOutcome;
  pollingStopped?: boolean;
  rechecking?: boolean;
  onCheckAgain?: () => void;
  onConversionQueued?: (jobId: number | null) => void;
  onOneAtATimeRefused?: () => void;
}

type ConvertStatus =
  | 'idle'
  | 'queued'
  | 'finished'
  | 'in_progress'
  | 'paywall'
  | 'oneAtATime'
  | 'conflict'
  | 'error';

const getType = (data: string | { object: string }): string | null => {
  if (typeof data === 'object' && 'object' in data) {
    return data.object;
  }
  return typeof data === 'string' ? data : null;
};

const FINISHED_STATUS_KEYS: Readonly<Record<FinishedJobStatus, string>> = {
  done: 'common:status.done',
  failed: 'common:status.failed',
  cancelled: 'common:status.cancelled',
  interrupted: 'common:status.interrupted',
};

const queuedJobId = (body: unknown): number | null =>
  typeof body === 'object' &&
  body != null &&
  'jobId' in body &&
  typeof body.jobId === 'number'
    ? body.jobId
    : null;

const isOneAtATimeRefusal = (body: unknown): boolean =>
  typeof body === 'object' &&
  body != null &&
  'reason' in body &&
  body.reason === 'free_plan_one_at_a_time';

function SearchObjectEntry(props: Readonly<Props>) {
  const {
    title,
    icon,
    url,
    id,
    type,
    setFavorites,
    setError,
    conversionRunningElsewhere = false,
    conversionOutcome,
    pollingStopped = false,
    rechecking = false,
    onCheckAgain,
    onConversionQueued,
    onOneAtATimeRefused,
  } = props;
  const oneAtATimeCueId = useId();
  const { t, i18n } = useTranslation('search');
  const navigate = useNavigate();
  const titleId = useId();
  const titleRef = useRef<HTMLSpanElement>(null);
  const location = useLocation();
  const favoriteSource = props.favoriteResult ?? props.isFavorite;
  const [favoriteSourceSeen, setFavoriteSourceSeen] = useState(favoriteSource);
  const [favorite, setFavorite] = useState(props.isFavorite === true);
  if (favoriteSourceSeen !== favoriteSource) {
    setFavoriteSourceSeen(favoriteSource);
    setFavorite(props.isFavorite === true);
  }
  const [savingFavorite, setSavingFavorite] = useState(false);
  const favoriteAction = favorite
    ? t('tools:rules.removeFromFavorites')
    : t('tools:rules.favoriteThisPage');
  const [status, setStatus] = useState<ConvertStatus>('idle');
  const [restarted, setRestarted] = useState(false);
  const [runningElsewhereSeen, setRunningElsewhereSeen] = useState(
    conversionRunningElsewhere
  );
  if (runningElsewhereSeen !== conversionRunningElsewhere) {
    setRunningElsewhereSeen(conversionRunningElsewhere);
    if (!conversionRunningElsewhere && status === 'oneAtATime') {
      setStatus('idle');
    }
  }
  const [outcomeSeen, setOutcomeSeen] = useState(conversionOutcome);
  if (outcomeSeen !== conversionOutcome) {
    setOutcomeSeen(conversionOutcome);
    if (conversionOutcome != null && status === 'queued') {
      setStatus(conversionOutcome === 'removed' ? 'idle' : 'finished');
    }
  }
  const finishedStatusKey =
    status === 'finished' &&
    conversionOutcome != null &&
    conversionOutcome !== 'removed'
      ? FINISHED_STATUS_KEYS[conversionOutcome]
      : null;
  const isReady =
    status === 'idle' || status === 'finished' || status === 'error';
  const [monthlyLimit, setMonthlyLimit] = useState<MonthlyLimitRefusal | null>(
    null
  );
  const monthlyCopy =
    monthlyLimit == null
      ? null
      : monthlyLimitCopy(t, i18n.language, monthlyLimit);

  const toggleFavorite = async () => {
    if (props.previewOnly) {
      setFavorite(!favorite);
      return;
    }
    if (savingFavorite) return;
    setSavingFavorite(true);
    try {
      const saved = favorite
        ? await get2ankiApi().deleteFavorite(id)
        : await get2ankiApi().addFavorite(id, getType(type));
      if (!saved) throw new Error(t('tools:rules.failedFavorite'));
      setFavorite(!favorite);
      props.onFavoriteChange?.(id, !favorite);
      setFavorites((pages) => {
        const others = pages.filter((page) => page.id !== id);
        return favorite
          ? others
          : [
              ...others,
              { id, title, url, icon, object: type, isFavorite: true },
            ];
      });
    } catch (error) {
      setError(error);
    } finally {
      setSavingFavorite(false);
    }
  };

  const openRules = () => {
    const params = new URLSearchParams();
    const resolvedType = getType(type);
    if (resolvedType) params.set('type', resolvedType);
    params.set('returnTo', location.pathname);
    navigate(`/rules/${encodeURIComponent(id)}?${params.toString()}`, {
      state: pageTitleState(title),
    });
  };

  const handleConvert = () => {
    if (!isReady) return;
    setStatus('in_progress');
    get2ankiApi()
      .convert(id, getType(type), title)
      .then(async (response) => {
        if (response.status === 202) {
          const body = await response.json().catch(() => null);
          setRestarted(body?.restarted === true);
          setStatus('queued');
          onConversionQueued?.(queuedJobId(body));
        } else if (response.status === 409) {
          setStatus('conflict');
        } else if (response.status === 402) {
          const body: unknown = await response.json().catch(() => null);
          if (isOneAtATimeRefusal(body)) {
            setStatus('oneAtATime');
            onOneAtATimeRefused?.();
          } else {
            setMonthlyLimit(monthlyLimitRefusalFromBody(body));
            setStatus('paywall');
          }
        } else if (response.status === 401) {
          setStatus('idle');
          redirectToLogin();
        } else {
          setStatus('error');
        }
      })
      .catch((error) => {
        setStatus('error');
        setError(error);
      });
  };

  const isConverting = status === 'in_progress';
  const isQueued = status === 'queued';
  const showsOneAtATimeCue =
    status === 'oneAtATime' || (isReady && conversionRunningElsewhere);
  const isRefusedOneAtATime = status === 'oneAtATime';
  const isBuilding = isQueued && !pollingStopped;
  const checkAgain = () => {
    onCheckAgain?.();
    titleRef.current?.focus();
  };
  const oneAtATimeCue = (
    <span className={styles.oneAtATimeCue}>
      <span id={oneAtATimeCueId}>{t('entry.oneAtATimeCue')}</span>{' '}
      <Link to="/pricing/">{t('entry.upgrade')}</Link>
    </span>
  );

  return (
    <div className={styles.entry} data-hj-suppress>
      <div className={styles.objectMeta}>
        <button
          type="button"
          className={styles.iconBtn}
          aria-pressed={favorite}
          aria-label={favoriteAction}
          aria-describedby={titleId}
          title={favoriteAction}
          disabled={savingFavorite}
          onClick={toggleFavorite}
        >
          <StarIcon />
        </button>
        <BlockIcon icon={icon} />
        <span
          id={titleId}
          ref={titleRef}
          tabIndex={-1}
          className={styles.objectTitle}
        >
          {title?.trim() || t('ankify:subscriptions.untitledPage')}
        </span>
      </div>
      {showsOneAtATimeCue && !isRefusedOneAtATime && oneAtATimeCue}
      <div role="status" className={styles.rowStatus}>
        {isRefusedOneAtATime && oneAtATimeCue}
        {isBuilding && rechecking && (
          <span
            className={`${styles.convertStatus} ${styles.convertStatusWrap}`}
          >
            {t('entry.checking')}
          </span>
        )}
        {isBuilding && !rechecking && (
          <span className={styles.convertStatus}>
            {restarted ? t('entry.remaking') : t('entry.added')}
            <Link to="/downloads">{t('entry.view')}</Link>
          </span>
        )}
        {isQueued && pollingStopped && (
          <span
            className={`${styles.convertStatus} ${styles.convertStatusWrap}`}
          >
            {t('entry.stillBuilding')}{' '}
            <button
              type="button"
              className={styles.inlineAction}
              onClick={checkAgain}
              aria-describedby={titleId}
            >
              {t('entry.checkAgain')}
            </button>
          </span>
        )}
        {finishedStatusKey != null && (
          <span className={styles.finishedStatus}>
            {t(finishedStatusKey)} ·{' '}
            <Link to="/downloads">{t('entry.view')}</Link>
          </span>
        )}
        {status === 'paywall' && monthlyCopy != null && (
          <span
            className={`${styles.convertStatus} ${styles.convertStatusWrap}`}
          >
            {monthlyCopy.title} {monthlyCopy.usage}{' '}
            <Link to="/pricing/">{t('entry.upgrade')}</Link>
          </span>
        )}
        {status === 'paywall' && monthlyCopy == null && (
          <span className={styles.convertStatus}>
            {t('entry.paywallText')}{' '}
            <Link to="/pricing/">{t('entry.upgrade')}</Link>
            {t('entry.paywallSuffix')}
          </span>
        )}
        {status === 'conflict' && (
          <span className={styles.convertStatus}>{t('entry.conflict')}</span>
        )}
        {status === 'error' && (
          <span className={styles.convertStatus}>{t('entry.error')}</span>
        )}
      </div>
      <div className={styles.objectActions}>
        <button
          type="button"
          className={styles.convertBtn}
          onClick={handleConvert}
          disabled={props.previewOnly || isConverting || isQueued}
          aria-describedby={showsOneAtATimeCue ? oneAtATimeCueId : titleId}
          aria-label={
            isConverting || isQueued
              ? t('entry.inProgress')
              : t('entry.convertToAnki')
          }
        >
          {isConverting || isQueued
            ? t('entry.inProgress')
            : t('entry.convert')}
        </button>
        <div className={styles.secondaryActions}>
          <a
            href={notionPageLink(id)}
            target="_blank"
            rel="noreferrer"
            className={styles.iconLink}
            aria-label={t('entry.openInNotion')}
            aria-describedby={titleId}
            title={t('entry.openInNotion')}
          >
            <img
              src="/icons/Notion_app_logo.png"
              alt=""
              width={20}
              height={20}
            />
          </a>
          <Link
            to={
              getType(type) === 'database'
                ? `/preview/database/${encodeURIComponent(id)}`
                : `/preview/${encodeURIComponent(id)}`
            }
            className={styles.iconLink}
            aria-label={t('entry.preview')}
            aria-describedby={titleId}
            title={t('entry.preview')}
          >
            <EyeIcon width={20} height={20} />
          </Link>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={openRules}
            aria-label={t('entry.configureRules')}
            aria-describedby={titleId}
            title={t('entry.configureRules')}
          >
            <DotsHorizontal width={20} height={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

export default SearchObjectEntry;

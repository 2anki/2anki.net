import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { MindmapLimitModal } from './MindmapLimitModal';
import {
  MindmapMapLimitError,
  MindmapSessionExpiredError,
  useMindmapList,
  useCreateMindmap,
  useDeleteMindmap,
} from './useMindmap';
import shared from '../../styles/shared.module.css';
import styles from './MindmapList.module.css';
import { ConfirmDeleteButton } from '../DownloadsPage/components/ConfirmDeleteButton';
import { track } from '../../lib/analytics/track';

export function MindmapList() {
  const { t, i18n } = useTranslation('tools');
  const navigate = useNavigate();
  const { data, isLoading, isError, isFetching, refetch } = useMindmapList();
  const [topic, setTopic] = useState('');
  const createMindmap = useCreateMindmap();
  const deleteMindmap = useDeleteMindmap();
  const [showLimitModal, setShowLimitModal] = useState(false);
  const [refusedMapLimit, setRefusedMapLimit] = useState<number | null>(null);
  const [createFailed, setCreateFailed] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const creating = useRef(false);
  const [deleteFailed, setDeleteFailed] = useState(false);

  const atCap =
    data?.access != null &&
    !data.access.hasUnlimited &&
    data.access.currentCount >= data.access.freeMapLimit;

  const nearCap =
    data?.access != null &&
    !data.access.hasUnlimited &&
    data.access.currentCount >= data.access.freeMapLimit - 1;

  async function handleDeleteMap(id: string) {
    try {
      await deleteMindmap.mutateAsync(id);
      setDeleteFailed(false);
    } catch {
      setDeleteFailed(true);
    }
  }

  async function handleNewMap() {
    if (atCap) {
      setShowLimitModal(true);
      return;
    }
    if (creating.current) return;
    creating.current = true;
    setCreateFailed(false);
    setSignedOut(false);
    try {
      const created = await createMindmap.mutateAsync(
        topic.trim() || t('mindmaps.untitled')
      );
      if (created?.id == null) {
        setCreateFailed(true);
        return;
      }
      track('mindmap_created');
      navigate(`/mindmaps/${created.id}`);
    } catch (error) {
      if (error instanceof MindmapMapLimitError) {
        setRefusedMapLimit(error.limit);
        setShowLimitModal(true);
      } else if (error instanceof MindmapSessionExpiredError) {
        setSignedOut(true);
        setCreateFailed(true);
      } else {
        setCreateFailed(true);
      }
    } finally {
      creating.current = false;
    }
  }

  if (showLimitModal) {
    return (
      <MindmapLimitModal
        limit={refusedMapLimit ?? data?.access.freeMapLimit ?? 3}
        canUpgrade={data?.access.canUpgrade ?? true}
        onClose={() => setShowLimitModal(false)}
      />
    );
  }

  const empty = data?.maps.length === 0;
  const dateFormat = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
  });
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div>
          <h1 className={shared.title}>{t('mindmaps.title')}</h1>
          <p className={shared.subtitle}>{t('mindmaps.subtitle')}</p>
        </div>
        {data != null && (
          <div className={empty ? styles.start : undefined}>
            {empty && (
              <div className={styles.example} aria-hidden="true">
                <span className={styles.root}>{t('mindmaps.cell')}</span>
                <span>{t('mindmaps.nucleus')}</span>
                <span>{t('mindmaps.membrane')}</span>
              </div>
            )}
            <form
              className={styles.create}
              onSubmit={(event) => {
                event.preventDefault();
                void handleNewMap();
              }}
            >
              <label className={styles.topic}>
                {t('mindmaps.topic')}
                <input
                  type="text"
                  value={topic}
                  placeholder={t('mindmaps.untitled')}
                  data-hj-suppress
                  autoComplete="off"
                  maxLength={120}
                  disabled={createMindmap.isPending}
                  onChange={(event) => setTopic(event.target.value)}
                />
              </label>
              <button
                type="submit"
                disabled={createMindmap.isPending}
                className={`${shared.btnPrimary} ${shared.btnInline}`}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                >
                  <path
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    d="M8 2v12M2 8h12"
                  />
                </svg>
                {t('mindmaps.newMap')}
              </button>
            </form>
          </div>
        )}
      </header>

      {isLoading && (
        <p role="status" className={shared.subtitle}>
          {t('mindmaps.readingMaps')}
        </p>
      )}
      {isError && (
        <div role="alert" className={styles.error}>
          <span>{t('mindmaps.loadFailed')}</span>
          <button
            type="button"
            className={`${shared.btnOutline} ${shared.btnInline}`}
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {t('mindmaps.tryAgain')}
          </button>
        </div>
      )}

      {createFailed && (
        <div role="alert" className={styles.error}>
          <span>
            {signedOut
              ? t('mindmaps.createSignedOut')
              : t('mindmaps.createFailed')}
          </span>
          {signedOut && (
            <a
              href="/login?redirect=/mindmaps"
              target="_blank"
              rel="noreferrer"
              className={`${shared.btnOutline} ${shared.btnInline}`}
            >
              {t('mindmaps.signIn')}
            </a>
          )}
          <button
            type="button"
            onClick={handleNewMap}
            disabled={createMindmap.isPending}
            className={`${shared.btnOutline} ${shared.btnInline}`}
          >
            {t('mindmaps.tryAgain')}
          </button>
        </div>
      )}

      {nearCap && !atCap && (
        <p className={styles.limit}>
          {t('mindmaps.monthlyLimit', {
            count: data?.access.freeMapLimit ?? 3,
          })}
        </p>
      )}

      {deleteFailed && (
        <div role="alert" className={styles.error}>
          {t('mindmaps.deleteFailed')}
        </div>
      )}

      {data != null && !empty && (
        <ul className={styles.maps}>
          {data.maps.map((map) => {
            const updated = new Date(map.updated_at);
            return (
              <li key={map.id} className={styles.mapRow}>
                <button
                  type="button"
                  onClick={() => navigate(`/mindmaps/${map.id}`)}
                  className={styles.mapOpen}
                  aria-labelledby={`mindmap-name-${map.id}`}
                  aria-describedby={`mindmap-details-${map.id}`}
                >
                  <svg
                    aria-hidden="true"
                    className={styles.branch}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                  >
                    <path d="M8 12h1a3 3 0 0 0 3-3V8a3 3 0 0 1 3-3h1M8 12h1a3 3 0 0 1 3 3v1a3 3 0 0 0 3 3h1" />
                    <rect x="2" y="9" width="6" height="6" rx="2" />
                    <rect x="16" y="2" width="6" height="6" rx="2" />
                    <rect x="16" y="16" width="6" height="6" rx="2" />
                  </svg>
                  <span className={styles.details}>
                    <span
                      id={`mindmap-name-${map.id}`}
                      className={styles.mapTitle}
                      data-hj-suppress
                    >
                      {map.title.trim() || t('mindmaps.untitled')}
                    </span>
                    <span
                      id={`mindmap-details-${map.id}`}
                      className={styles.meta}
                    >
                      {map.data != null && (
                        <span>
                          {t('mindmaps.nodeCount', {
                            count: map.data.nodes.length,
                          })}{' '}
                          ·{' '}
                          {t('mindmaps.edgeCount', {
                            count: map.data.edges.length,
                          })}
                        </span>
                      )}
                      {Number.isFinite(updated.getTime()) && (
                        <time dateTime={map.updated_at}>
                          {t('mindmaps.updated', {
                            date: dateFormat.format(updated),
                          })}
                        </time>
                      )}
                    </span>
                  </span>
                </button>
                <span className={styles.deleteSlot}>
                  <ConfirmDeleteButton
                    label={t('mindmaps.deleteAria')}
                    title={t('mindmaps.deleteAria')}
                    describedBy={`mindmap-name-${map.id}`}
                    onConfirm={() => handleDeleteMap(map.id)}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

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
  const { t } = useTranslation('tools');
  const navigate = useNavigate();
  const { data, isLoading } = useMindmapList();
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
      const created = await createMindmap.mutateAsync(t('mindmaps.untitled'));
      if (created?.id != null) {
        track('mindmap_created');
        navigate(`/mindmaps/${created.id}`);
      }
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

  if (isLoading) {
    return (
      <div className={shared.page}>
        <p
          style={{
            fontSize: 'var(--text-sm)',
            color: 'var(--color-text-secondary)',
          }}
        >
          {t('mindmaps.readingMaps')}
        </p>
      </div>
    );
  }

  return (
    <div className={shared.page}>
      <div
        className={shared.pageHeader}
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '1rem',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1 className={shared.title}>{t('mindmaps.title')}</h1>
          <p className={shared.subtitle}>{t('mindmaps.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={handleNewMap}
          disabled={createMindmap.isPending}
          className={`${shared.btnPrimary} ${shared.btnInline}`}
        >
          {t('mindmaps.newMap')}
        </button>
      </div>

      {createFailed && (
        <div
          role="alert"
          className={shared.notificationDanger}
          style={{
            marginBottom: '1rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
            flexWrap: 'wrap',
          }}
        >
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
        <div
          className={shared.notificationInfo}
          style={{ marginBottom: '1rem' }}
        >
          {t('mindmaps.monthlyLimit', {
            count: data?.access.freeMapLimit ?? 3,
          })}
        </div>
      )}

      {deleteFailed && (
        <div
          role="alert"
          className={shared.alertDanger}
          style={{ marginBottom: '1rem' }}
        >
          {t('mindmaps.deleteFailed')}
        </div>
      )}

      {data?.maps.length === 0 && (
        <div className={shared.emptyState}>
          <p
            style={{
              marginBottom: '1rem',
              color: 'var(--color-text-primary)',
              fontSize: 'var(--text-sm)',
            }}
          >
            {t('mindmaps.noMapsYet')}
          </p>
          <button
            type="button"
            onClick={handleNewMap}
            disabled={createMindmap.isPending}
            className={`${shared.btnOutline} ${shared.btnInline}`}
          >
            {t('mindmaps.newMap')}
          </button>
        </div>
      )}

      {(data?.maps ?? []).map((map) => {
        const displayTitle =
          map.title.length === 0 ? t('mindmaps.untitled') : map.title;
        return (
          <div key={map.id} className={styles.mapRow}>
            <button
              type="button"
              onClick={() => navigate(`/mindmaps/${map.id}`)}
              className={styles.mapOpen}
            >
              <span
                id={`mindmap-name-${map.id}`}
                className={styles.mapTitle}
                data-hj-suppress
              >
                {displayTitle}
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
          </div>
        );
      })}
    </div>
  );
}

import { memo, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import CloseIcon from '../../../components/icons/CloseIcon';
import DownloadIcon from '../../../components/icons/DownloadIcon';
import ArrowRightIcon from '../../../components/icons/ArrowRightIcon';
import PencilIcon from '../../../components/icons/PencilIcon';
import TrashIcon from '../../../components/icons/TrashIcon';
import { track } from '../../../lib/analytics/track';
import {
  downloadNoteTypeApkg,
  type NoteTypeStarter,
} from '../../../lib/backend/templates';
import { useDialog } from '../../../lib/hooks/useDialog';
import sharedStyles from '../../../styles/shared.module.css';
import styles from '../TemplatesPage.module.css';
import { buildPreviewDocument } from '../renderNoteTypePreview';
import { PreviewFrame } from './PreviewFrame';
import { TemplateSourceLink } from './TemplateSourceLink';

interface TemplateCardProps {
  starter: NoteTypeStarter;
  onDelete?: (starter: NoteTypeStarter) => Promise<void>;
}

function Thumbnail({
  starter,
  back,
  nameId,
}: Readonly<{ starter: NoteTypeStarter; back?: boolean; nameId: string }>) {
  const { t } = useTranslation('tools');
  return (
    <div className={styles.art} inert>
      <PreviewFrame
        previewDocument={buildPreviewDocument(
          starter.noteType,
          starter.previewData,
          back ? 'back' : 'front',
          'gallery'
        )}
        title={t('templates.preview')}
        describedBy={nameId}
        className={styles.frame}
      />
    </div>
  );
}

export const TemplatePreset = memo(function TemplatePreset({
  starter,
  owned,
  onPick,
}: Readonly<{
  starter: NoteTypeStarter;
  owned: boolean;
  onPick: (starter: NoteTypeStarter) => void;
}>) {
  const nameId = useId();
  const language = owned ? undefined : 'en';
  return (
    <li className={styles.preset} data-hj-suppress={owned || undefined}>
      <Thumbnail starter={starter} nameId={nameId} />
      <div className={styles.titleRow}>
        <button
          type="button"
          id={nameId}
          lang={language}
          dir="auto"
          className={styles.pick}
          onClick={() => {
            track('note_type_gallery_used', { action: 'pick' });
            onPick(starter);
          }}
        >
          {starter.name} <ArrowRightIcon width={18} height={18} />
        </button>
        <TemplateSourceLink compact source={starter.source} />
      </div>
      <p className={styles.description} lang={language} dir="auto">
        {starter.description}
      </p>
    </li>
  );
});

export async function downloadTemplate(starter: NoteTypeStarter) {
  const blob = await downloadNoteTypeApkg(
    starter.noteType,
    starter.previewData
  );
  const filename = (starter.name.trim() || 'note-type').replace(
    /[^A-Za-z0-9\-_ ]/g,
    '_'
  );
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = `${filename}.apkg`;
  document.body.appendChild(anchor);
  try {
    anchor.click();
    track('note_type_gallery_used', { action: 'download' });
  } finally {
    anchor.remove();
    URL.revokeObjectURL(anchor.href);
  }
}

export const TemplateCard = memo(function TemplateCard({
  starter,
  onDelete,
}: Readonly<TemplateCardProps>) {
  const { t } = useTranslation('tools');
  const nameId = useId();
  const [back, setBack] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useDialog(expanded, () => setExpanded(false));
  const owned = Boolean(onDelete);
  const contentLanguage = owned ? undefined : 'en';

  function openPreview() {
    setExpanded(true);
    track('note_type_gallery_used', { action: 'preview' });
  }

  function closePreview() {
    dialog.current?.close?.();
    setExpanded(false);
  }

  async function download() {
    setBusy(true);
    setError(null);
    try {
      await downloadTemplate(starter);
    } catch {
      setError(t('templates.couldNotGenerate'));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (
      !onDelete ||
      !globalThis.confirm(t('templates.deleteConfirm', { name: starter.name }))
    ) {
      return;
    }
    setError(null);
    try {
      await onDelete(starter);
    } catch {
      setError(t('templates.couldNotDelete'));
    }
  }

  function actions(labelId: string) {
    return (
      <div className={styles.actions}>
        {labelId === nameId && (
          <button
            type="button"
            className={styles.flip}
            aria-describedby={nameId}
            onClick={() => {
              setBack(!back);
              if (!back) track('note_type_gallery_used', { action: 'flip' });
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              strokeWidth="1.8"
              stroke="currentColor"
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8m0-5v5h-5m5 4a9 9 0 0 1-15.5 6.2L3 16m0 5v-5h5" />
            </svg>
            {back ? t('templates.showFront') : t('templates.showAnswer')}
          </button>
        )}
        <Link
          className={styles.customize}
          onClick={() =>
            track('note_type_gallery_used', {
              action: owned ? 'edit' : 'customize',
            })
          }
          to={`/templates/edit/${encodeURIComponent(starter.id)}`}
          aria-describedby={labelId}
        >
          <PencilIcon width={16} height={16} />
          {owned ? t('templates.edit') : t('templates.customize')}
        </Link>
        <button
          type="button"
          className={styles.download}
          title={t('templates.downloadApkg')}
          onClick={download}
          disabled={busy}
          aria-label={
            busy ? t('templates.preparingApkg') : t('templates.downloadApkg')
          }
          aria-describedby={labelId}
        >
          <DownloadIcon width={17} height={17} />
          <span>
            {busy ? t('templates.preparing') : t('templates.download')}
          </span>
        </button>
        {owned && !expanded && (
          <button
            type="button"
            className={styles.delete}
            onClick={remove}
            aria-label={t('templates.delete')}
            aria-describedby={nameId}
            title={t('templates.delete')}
          >
            <TrashIcon width={17} height={17} />
          </button>
        )}
      </div>
    );
  }

  const alert = error && (
    <p className={styles.error} role="alert">
      {error}
    </p>
  );
  return (
    <li className={styles.card} data-hj-suppress={owned || undefined}>
      <div className={styles.sample}>
        <Thumbnail starter={starter} back={back} nameId={nameId} />
        <button
          type="button"
          className={styles.expand}
          aria-describedby={nameId}
          aria-haspopup="dialog"
          onClick={openPreview}
        >
          <span className={sharedStyles.srOnly}>{t('templates.preview')}</span>
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5" />
          </svg>
        </button>
      </div>
      <div className={styles.body}>
        <div className={styles.titleRow}>
          <h3 id={nameId} lang={contentLanguage} className={styles.name}>
            <button
              type="button"
              dir="auto"
              aria-haspopup="dialog"
              className={styles.nameButton}
              onClick={openPreview}
            >
              {starter.name}
            </button>
          </h3>
          <TemplateSourceLink compact source={starter.source} />
        </div>
        {starter.description && (
          <p className={styles.description} dir="auto" lang={contentLanguage}>
            {starter.description}
          </p>
        )}
        {!expanded && alert}
        {actions(nameId)}
      </div>

      {expanded && (
        <dialog
          ref={dialog}
          className={sharedStyles.dialog}
          aria-labelledby="note-type-preview-title"
        >
          <div
            className={`${sharedStyles.modalCard} ${styles.dialog}`}
            data-hj-suppress={owned || undefined}
          >
            <header className={sharedStyles.modalHeader}>
              <h2
                id="note-type-preview-title"
                className={sharedStyles.modalHeaderTitle}
                lang={contentLanguage}
                dir="auto"
              >
                {starter.name}
              </h2>
              <button
                type="button"
                className={sharedStyles.modalClose}
                onClick={closePreview}
                aria-label={t('templates.close')}
              >
                <CloseIcon width={21} height={21} />
              </button>
            </header>
            <div className={styles.modalBody}>
              {starter.description && (
                <p
                  className={styles.modalDescription}
                  dir="auto"
                  lang={contentLanguage}
                >
                  {starter.description}
                </p>
              )}
              {(['front', 'back'] as const).map((face) => (
                <div key={face} className={styles.modalSide}>
                  <span>{t(`templates.${face}`)}</span>
                  <div className={styles.modalFrameWrap}>
                    <PreviewFrame
                      previewDocument={buildPreviewDocument(
                        starter.noteType,
                        starter.previewData,
                        face,
                        'detail'
                      )}
                      title={t(`templates.${face}`)}
                      className={styles.frame}
                    />
                  </div>
                </div>
              ))}
              <div className={styles.fields}>
                <span>{t('templates.fields')}</span>
                <bdi>
                  {starter.noteType.flds.map((field) => field.name).join(' · ')}
                </bdi>
                <TemplateSourceLink source={starter.source} />
              </div>
              {alert}
            </div>
            <footer className={styles.footer}>
              {actions('note-type-preview-title')}
            </footer>
          </div>
        </dialog>
      )}
    </li>
  );
});

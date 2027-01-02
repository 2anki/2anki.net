import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  aiProviderCompany,
  aiProviderPickerShown,
  aiProviderProductName,
  currentAiProviderId,
  offeredAiProviderIds,
  storedAiProviderIsGone,
  type AiProviderId,
  type AiProvidersSession,
} from '../../lib/aiProvider/aiProviders';
import {
  saveAiProvider,
  type AiProviderSaveResult,
} from '../../lib/aiProvider/aiProviderSave';
import choices from '../../pages/AccountPage/components/PreferenceChoices.module.css';
import { usesFullWidthStops } from '../../pages/UploadPage/components/UploadForm/helpers/joinLiveSentences';
import CheckIcon from '../icons/CheckIcon';
import ChevronRightIcon from '../icons/ChevronRightIcon';
import pickerStyles from '../LanguagePicker/LanguagePicker.module.css';
import styles from './AiProviderOptions.module.css';

type SaveState =
  | { status: 'idle' }
  | { status: 'saving' | AiProviderSaveResult['state']; id: AiProviderId };

const SAVED_LABEL_MS = 3500;

const FAILURES: ReadonlySet<SaveState['status']> = new Set([
  'not_offered',
  'failed',
  'failed_ai_off',
]);

const ARROW_STEPS = new Map<string, number>([
  ['ArrowDown', 1],
  ['ArrowRight', 1],
  ['ArrowUp', -1],
  ['ArrowLeft', -1],
]);

interface AiProviderOptionsProps {
  aiProviders: AiProvidersSession | null | undefined;
  titleId: string;
  uploadAiOn?: boolean;
  onlyOneLeft?: ReactNode;
}

export function AiProviderOptions({
  aiProviders,
  titleId,
  uploadAiOn = false,
  onlyOneLeft = null,
}: Readonly<AiProviderOptionsProps>) {
  const { t, i18n } = useTranslation('account');
  const queryClient = useQueryClient();
  const offered = offeredAiProviderIds(aiProviders);
  const [showDetails, setShowDetails] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle' });
  const [turnedUploadsOff, setTurnedUploadsOff] = useState(false);
  const detailsId = useId();
  const saving = saveState.status === 'saving';
  const optionRefs = useRef(new Map<AiProviderId, HTMLButtonElement>());

  useEffect(() => {
    if (saveState.status !== 'saved') return;
    const timer = setTimeout(
      () => setSaveState({ status: 'idle' }),
      SAVED_LABEL_MS
    );
    return () => clearTimeout(timer);
  }, [saveState]);

  const current = storedAiProviderIsGone(aiProviders)
    ? null
    : currentAiProviderId(aiProviders);

  const saved = saveState.status === 'saved' && saveState.id === current;
  const failed = FAILURES.has(saveState.status);
  if (failed && saveState.status !== 'idle' && saveState.id === current) {
    setSaveState({ status: 'idle' });
  }

  const uploadsOffNote =
    turnedUploadsOff && !uploadAiOn && !saving
      ? t('aiProvider.uploadsOff')
      : null;
  const sentenceGap = usesFullWidthStops(i18n.resolvedLanguage ?? 'en')
    ? ''
    : ' ';

  const withUploadsOff = (sentence: string) => (
    <>
      <span>{sentence}</span>
      {uploadsOffNote != null && (
        <>
          {sentenceGap}
          <span>{uploadsOffNote}</span>
        </>
      )}
    </>
  );

  const statusText = () => {
    if (saving) return t('aiProvider.saving');
    if (saved) {
      return t('aiProvider.saved', { provider: aiProviderCompany(current) });
    }
    if (saveState.status === 'not_offered') return t('aiProvider.notOffered');
    if (failed) return t('aiProvider.saveFailed');
    if (current == null) return t('aiProvider.storedGone');
    return t('aiProvider.current', { provider: aiProviderCompany(current) });
  };

  if (!aiProviderPickerShown(aiProviders)) {
    if (current == null || !offered.includes(current)) return null;
    const withdrawn = saveState.status === 'not_offered';
    if (!saved && !withdrawn && uploadsOffNote == null) return onlyOneLeft;
    return (
      <div role="status" className={pickerStyles.rowDescription}>
        {withUploadsOff(
          withdrawn
            ? t('aiProvider.withdrawn', {
                provider: aiProviderCompany(current),
              })
            : statusText()
        )}
      </div>
    );
  }

  const choose = async (id: AiProviderId) => {
    if (id === current || saving) return;
    setSaveState({ status: 'saving', id });
    const result = await saveAiProvider(queryClient, aiProviders, id);
    setSaveState({
      status: result.state,
      id: result.state === 'saved' ? result.provider : id,
    });
    if (result.state !== 'failed' && result.state !== 'not_offered') {
      setTurnedUploadsOff(true);
    }
  };

  const tabStop =
    current != null && offered.includes(current) ? current : offered[0];

  const moveWithArrow = (event: KeyboardEvent, index: number) => {
    const step = ARROW_STEPS.get(event.key);
    if (step == null) return;
    event.preventDefault();
    if (saving) return;
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const offset =
      horizontal && document.documentElement.dir === 'rtl' ? -step : step;
    const next = offered[(index + offset + offered.length) % offered.length];
    optionRefs.current.get(next)?.focus();
    choose(next);
  };

  const statusStyle = () => {
    if (!saving && (current == null || failed)) return styles.error;
    return uploadsOffNote == null
      ? choices.status
      : pickerStyles.rowDescription;
  };

  return (
    <div>
      <div className={pickerStyles.labeledRow}>
        <div>
          <div className={styles.heading}>
            <h3 id={titleId} className={pickerStyles.rowLabel}>
              {t('aiProvider.title')}
            </h3>
            {saved && (
              <span aria-hidden="true" className={styles.saved}>
                {t('aiProvider.savedLabel')}
              </span>
            )}
          </div>
          <p className={pickerStyles.rowDescription}>
            {t('aiProvider.description')}
          </p>
          {offered.length > 0 && (
            <button
              className={styles.detailsButton}
              type="button"
              aria-expanded={showDetails}
              aria-controls={detailsId}
              onClick={() => setShowDetails((shown) => !shown)}
            >
              {t('aiProvider.details')}
              <ChevronRightIcon width={16} height={16} />
            </button>
          )}
        </div>
        {offered.length > 0 && (
          <div
            id={detailsId}
            className={`${choices.actions} ${showDetails ? styles.expanded : styles.options}`}
            role="radiogroup"
            aria-labelledby={titleId}
            aria-busy={saving}
          >
            {offered.map((id, index) => (
              <button
                key={id}
                ref={(element) => {
                  if (element == null) optionRefs.current.delete(id);
                  else optionRefs.current.set(id, element);
                }}
                type="button"
                className={choices.button}
                role="radio"
                aria-checked={id === current}
                aria-disabled={saving}
                aria-label={aiProviderProductName(id)}
                aria-describedby={`${detailsId}-${id}`}
                tabIndex={id === tabStop ? 0 : -1}
                onClick={() => choose(id)}
                onKeyDown={(event) => moveWithArrow(event, index)}
              >
                <span className={styles.indicator} aria-hidden="true">
                  {saving && saveState.id === id && (
                    <span className={styles.spinner} />
                  )}
                  {current === id && <CheckIcon width={16} height={16} />}
                </span>
                <span>{aiProviderProductName(id)}</span>
                <span
                  className={styles.detail}
                  id={`${detailsId}-${id}`}
                  hidden={!showDetails}
                >
                  {t(`aiProvider.detail.${id}`)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <p role="status" className={statusStyle()}>
        {withUploadsOff(statusText())}
      </p>
    </div>
  );
}

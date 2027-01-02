import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';

import { useDropZone } from '../../lib/hooks/useDropZone';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import { AI_CREDITS_QUERY_KEY } from '../../lib/hooks/useAiCredits';
import { AI_GIFT_QUERY_KEY } from '../../lib/hooks/useAiGift';
import { formatCreditPackExpiry } from '../../lib/credits/formatCreditPackExpiry';
import { aiCreditsExhaustedCopyKey } from '../../components/ChatPanel/aiCreditsExhaustedCopy';
import { AiProviderRefusal } from '../../components/AiProviderRefusal/AiProviderRefusal';
import ConsentModal from '../../components/ConsentModal/ConsentModal';
import { parseAiProviderId } from '../../lib/aiProvider/aiProviders';
import { BuyCreditsButton } from '../../components/BuyCreditsButton/BuyCreditsButton';
import { isPayingUser } from '../../components/NavigationBar/helpers/getPlanLabel';
import { track } from '../../lib/analytics/track';
import styles from '../../styles/shared.module.css';
import pageStyles from './PhotoToFlashcardsPage.module.css';
import { readPhotoHandoff } from '../../lib/photos/photosFromUpload';
import {
  THROWAWAY_EMAIL_CODE,
  ThrowawayEmailPhotoHint,
  ThrowawayEmailPhotoRefusal,
} from '../../components/ThrowawayEmailPhotoNotice/ThrowawayEmailPhotoNotice';
import {
  prepareImageForVision,
  type PreparedImage,
} from '../../lib/image/prepareImageForVision';
import { ImageTooLargeToShrinkError } from '../../lib/image/ImageTooLargeToShrinkError';
import { parseNeedsChoice, type PhotoNeedsChoice } from './photoChoice';
import { PhotoChoiceView, type PhotoBuildRequest } from './PhotoChoiceView';

const ALLOWED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
];
const PICKER_ACCEPT = [...ALLOWED_TYPES, '.heic', '.heif'].join(',');
const MAX_SIZE_BYTES = 10 * 1024 * 1024;
const PHOTO_ATTEMPTS_LIMITED_CODE = 'photo_attempts_limited';
const AI_UNAVAILABLE_CODE = 'ai_unavailable';
const AI_PROVIDER_UNAVAILABLE_CODE = 'ai_provider_unavailable';
const CONSENT_REQUIRED_CODE = 'consent_required';

type Status = 'idle' | 'reading' | 'done';
type ResumeAfterConsent =
  | {
      from: 'photos';
      activeMode: PhotoMode;
      startIndex: number;
      cardsSoFar: number;
    }
  | { from: 'choice'; build: PhotoBuildRequest };
type UploadSource = 'camera' | 'library';
type Density = 'sparse' | 'balanced' | 'dense';
type PhotoMode = 'generative' | 'verbatim';

interface SelectedPhoto {
  id: string;
  file: File;
  previewUrl: string;
}

interface PendingChoice {
  photoIndex: number;
  photo: SelectedPhoto;
  name: string;
  prepared: PreparedImage;
  result: PhotoNeedsChoice;
  cardsSoFar: number;
}

function isJsonResponse(res: Response): boolean {
  return (res.headers.get('Content-Type') ?? '').includes('application/json');
}

const MIN_CARDS = 1;
const MAX_CARDS = 20;
const DEFAULT_CARDS = 10;

const CARD_COUNT_STORAGE_KEY = 'photoToFlashcards.cardCount';
const MCQ_ENABLED_STORAGE_KEY = 'photoToFlashcards.mcqEnabled';

function readStoredCardCount(): number {
  if (typeof window === 'undefined') return DEFAULT_CARDS;
  const stored = Number(window.localStorage.getItem(CARD_COUNT_STORAGE_KEY));
  if (!Number.isFinite(stored) || stored < MIN_CARDS || stored > MAX_CARDS) {
    return DEFAULT_CARDS;
  }
  return Math.round(stored);
}

function readStoredMcqEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(MCQ_ENABLED_STORAGE_KEY) === 'true';
}

function cardCountToDensity(count: number): Density {
  if (count <= 5) return 'sparse';
  if (count <= 10) return 'balanced';
  return 'dense';
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function makePhotoId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
    ''
  );
  return `photo-${Date.now()}-${hex}`;
}

function validatePhoto(file: File): string | null {
  if (file.size > MAX_SIZE_BYTES) {
    return 'photo.overLimit';
  }
  if (file.type !== '' && !ALLOWED_TYPES.includes(file.type)) {
    return 'photo.badFormat';
  }
  return null;
}

export function PhotoToFlashcardsPage() {
  const { t } = useTranslation('tools');
  const language = useAppLanguage();
  const { data } = useUserLocals();
  const queryClient = useQueryClient();
  const isPaying = isPayingUser(data?.locals);
  const onThrowawayAddress = data?.user?.disposable_email === true;

  const [deckName, setDeckName] = useState('');
  const [photos, setPhotos] = useState<SelectedPhoto[]>([]);
  const [status, setStatus] = useState<Status>('idle');
  const [cardCount, setCardCount] = useState(0);
  const [error, setError] = useState<ReactNode>(null);
  const [creditsError, setCreditsError] = useState<string | null>(null);
  const [uploadSource, setUploadSource] = useState<UploadSource>('library');
  const [includeSourceImage, setIncludeSourceImage] = useState(true);
  const [targetCardCount, setTargetCardCount] =
    useState<number>(readStoredCardCount);
  const density: Density = cardCountToDensity(targetCardCount);
  const [mode, setMode] = useState<PhotoMode>('generative');
  const [includeMcq, setIncludeMcq] = useState<boolean>(readStoredMcqEnabled);
  const [verbatimEmptyState, setVerbatimEmptyState] = useState(false);
  const [pendingChoice, setPendingChoice] = useState<PendingChoice | null>(
    null
  );
  const [building, setBuilding] = useState(false);
  const [choiceError, setChoiceError] = useState<ReactNode>(null);
  const [choiceCreditsError, setChoiceCreditsError] = useState<string | null>(
    null
  );
  const [handoffNotice, setHandoffNotice] = useState<{
    loaded: number;
    skipped: number;
  } | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t: tCredits, i18n } = useTranslation('aicredits');
  const [resumeAfterConsent, setResumeAfterConsent] =
    useState<ResumeAfterConsent | null>(null);
  const [creditsConfirmation, setCreditsConfirmation] = useState<string | null>(
    null
  );

  useEffect(() => {
    if (searchParams.get('credits') !== 'added') return;
    setCreditsConfirmation(
      tCredits('confirmation', {
        date: formatCreditPackExpiry(i18n.language),
      })
    );
    queryClient.invalidateQueries({ queryKey: AI_CREDITS_QUERY_KEY });
    queryClient.invalidateQueries({ queryKey: AI_GIFT_QUERY_KEY });
    const next = new URLSearchParams(searchParams);
    next.delete('credits');
    next.delete('session_id');
    const qs = next.toString();
    navigate(qs ? `/photo-to-deck?${qs}` : '/photo-to-deck', {
      replace: true,
    });
  }, [searchParams, navigate, queryClient, tCredits, i18n.language]);
  const modeGroupRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const convertButtonRef = useRef<HTMLButtonElement>(null);

  const photoCount = photos.length;

  const resetInputs = () => {
    if (fileInputRef.current != null) fileInputRef.current.value = '';
    if (cameraInputRef.current != null) cameraInputRef.current.value = '';
  };

  const closeChoice = () => {
    setPendingChoice(null);
    setBuilding(false);
    setChoiceError(null);
    setChoiceCreditsError(null);
  };

  const reset = () => {
    photos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    setPhotos([]);
    setStatus('idle');
    setCardCount(0);
    setError(null);
    setCreditsError(null);
    setVerbatimEmptyState(false);
    setHandoffNotice(null);
    closeChoice();
    resetInputs();
  };

  const appendPhotos = (incoming: File[], source: UploadSource) => {
    if (incoming.length === 0) return;
    setError(null);
    setCreditsError(null);

    const accepted: SelectedPhoto[] = [];
    let rejection: string | null = null;
    for (const file of incoming) {
      const issue = validatePhoto(file);
      if (issue != null) {
        rejection = issue;
        continue;
      }
      accepted.push({
        id: makePhotoId(),
        file,
        previewUrl: URL.createObjectURL(file),
      });
    }

    if (accepted.length === 0) {
      if (rejection != null) setError(t(rejection));
      resetInputs();
      return;
    }

    if (rejection != null) setError(t(rejection));
    setUploadSource(source);
    setPhotos((current) => [...current, ...accepted]);
    setStatus('idle');
    setCardCount(0);
    setVerbatimEmptyState(false);
    resetInputs();
  };

  // Photos handed over from the upload page arrive in router state; they are
  // loaded once, the same way picked photos are, and nothing runs until the
  // person presses Make cards.
  const handoffTakenRef = useRef(false);
  useEffect(() => {
    if (handoffTakenRef.current) return;
    const handoff = readPhotoHandoff(location.state);
    if (handoff == null) return;
    handoffTakenRef.current = true;
    appendPhotos(handoff.photos, 'library');
    if (handoff.skipped > 0) {
      setHandoffNotice({
        loaded: handoff.photos.length,
        skipped: handoff.skipped,
      });
    }
    navigate(location.pathname, { replace: true, state: null });
    // Read once on arrival; later state changes are this page's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Array.from(e.target.files ?? []);
    appendPhotos(next, 'library');
  };

  const handleCameraInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = Array.from(e.target.files ?? []);
    appendPhotos(next, 'camera');
  };

  const handleCardCountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = Number(e.target.value);
    if (!Number.isFinite(raw)) return;
    const clamped = Math.min(MAX_CARDS, Math.max(MIN_CARDS, Math.round(raw)));
    setTargetCardCount(clamped);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CARD_COUNT_STORAGE_KEY, String(clamped));
    }
  };

  const { dropHover, dragProps } = useDropZone<HTMLLabelElement>({
    onDrop: (e) => {
      if (status !== 'reading')
        appendPhotos(Array.from(e.dataTransfer.files), 'library');
    },
  });

  const pastePhotos = useEffectEvent((e: ClipboardEvent) => {
    if (e.defaultPrevented || status === 'reading' || pendingChoice != null)
      return;
    const target = e.target;
    if (
      target instanceof Element &&
      target.closest(
        'textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], dialog, [role="dialog"], [aria-modal="true"]'
      )
    )
      return;
    if (
      target instanceof HTMLInputElement &&
      !['radio', 'checkbox', 'button', 'submit', 'reset', 'file'].includes(
        target.type
      )
    )
      return;
    const images = Array.from(e.clipboardData?.files ?? []).filter((file) =>
      file.type.startsWith('image/')
    );
    if (images.length === 0) return;
    e.preventDefault();
    appendPhotos(images, 'library');
  });

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => pastePhotos(e);
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  const removePhoto = (id: string) => {
    setPhotos((current) => {
      const removed = current.find((p) => p.id === id);
      if (removed != null) URL.revokeObjectURL(removed.previewUrl);
      return current.filter((p) => p.id !== id);
    });
    setStatus('idle');
    setCardCount(0);
    setVerbatimEmptyState(false);
    setError(null);
    setCreditsError(null);
  };

  type DeckOutcome =
    | { cardCount: number }
    | { error: ReactNode }
    | { creditsExhausted: string }
    | { noQuestions: true }
    | { consentRequired: true }
    | { needsChoice: PhotoNeedsChoice };

  type ConvertOutcome =
    | Exclude<DeckOutcome, { needsChoice: PhotoNeedsChoice }>
    | { needsChoice: PhotoNeedsChoice; prepared: PreparedImage };

  const convertOnePhoto = async (
    photo: SelectedPhoto,
    name: string,
    activeMode: PhotoMode
  ): Promise<ConvertOutcome> => {
    let prepared: PreparedImage;
    try {
      prepared = await prepareImageForVision(photo.file);
    } catch (decodeError) {
      return {
        error:
          decodeError instanceof ImageTooLargeToShrinkError
            ? t('photo.tooLarge')
            : t('photo.readError'),
      };
    }

    const outcome = await requestDeck(prepared, name, activeMode, {});
    if ('needsChoice' in outcome) {
      return { needsChoice: outcome.needsChoice, prepared };
    }
    return outcome;
  };

  const requestDeck = async (
    prepared: PreparedImage,
    name: string,
    activeMode: PhotoMode,
    build: PhotoBuildRequest
  ): Promise<DeckOutcome> => {
    const res = await fetch('/api/image-occlusion/photo-to-deck', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: prepared.base64,
        mediaType: prepared.mediaType,
        deckName: name,
        width: prepared.width,
        height: prepared.height,
        includeSourceImage,
        density,
        mode: activeMode,
        mcqEnabled: includeMcq && isPaying,
        source: 'web',
        clarify: '1',
        language,
        ...build,
      }),
    });

    if (res.status === 404) {
      return { error: t('photo.notAvailable') };
    }
    if (res.status === 401 || res.status === 403) {
      return { error: t('photo.signIn') };
    }
    if (res.status === 413) {
      return {
        error: t('photo.tooLarge'),
      };
    }
    if (res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as {
        code?: string;
        used?: number;
        limit?: number;
      };
      if (body.code === THROWAWAY_EMAIL_CODE) {
        return { error: <ThrowawayEmailPhotoRefusal /> };
      }
      if (body.code === PHOTO_ATTEMPTS_LIMITED_CODE) {
        const limit = body.limit ?? 25;
        track('photo_attempts_limited', { used: body.used ?? limit, limit });
        return { error: t('photo.attemptsLimited', { limit }) };
      }
      const limit = body.limit ?? 5;
      const used = body.used ?? limit;
      track('photo_quota_reached', { used, limit });
      return {
        error: t('photo.quotaReached', { limit }),
      };
    }
    if (res.status === 422) {
      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
        code?: string;
      };
      if (body.code === 'no_ready_made_questions') {
        return { noQuestions: true };
      }
      if (body.code === 'no_cards_generated') {
        return { error: t('photo.noCardsGenerated') };
      }
      if (body.code === 'unreadable') {
        return { error: t('photo.readError') };
      }
      return { error: t('photo.genericReadError') };
    }
    if (res.status === 402) {
      queryClient.invalidateQueries({ queryKey: AI_CREDITS_QUERY_KEY });
      return {
        creditsExhausted: t(aiCreditsExhaustedCopyKey(data?.locals), {
          ns: 'chat',
        }),
      };
    }
    if (!res.ok) {
      const body = (await res
        .json()
        .catch(() => ({ message: res.statusText }))) as {
        message?: string;
        code?: string;
      };
      if (body.code === AI_UNAVAILABLE_CODE) {
        return { error: t('photo.aiUnavailable') };
      }
      if (body.code === AI_PROVIDER_UNAVAILABLE_CODE) {
        return { error: <AiProviderRefusal /> };
      }
      if (body.code === CONSENT_REQUIRED_CODE) {
        return { consentRequired: true };
      }
      return { error: t('photo.somethingBroke') };
    }

    if (isJsonResponse(res)) {
      const needsChoice = parseNeedsChoice(
        await res
          .clone()
          .json()
          .catch(() => null)
      );
      if (needsChoice != null) return { needsChoice };
    }

    const count = Number(res.headers.get('X-Card-Count') ?? '0');
    const blob = await res.blob();
    downloadBlob(blob, `${name}.apkg`);
    return { cardCount: count };
  };

  const buildDeckName = (
    photo: SelectedPhoto,
    index: number,
    total: number
  ): string => {
    const trimmed = deckName.trim();
    const fallback =
      photo.file.name.replace(/\.[^.]+$/, '') || t('photo.deckFallback');
    if (trimmed.length === 0) return fallback;
    return total === 1 ? trimmed : `${trimmed} ${index + 1}`;
  };

  const runConversion = async (activeMode: PhotoMode) => {
    if (photos.length === 0) {
      setError(t('photo.addFirst'));
      return;
    }
    setError(null);
    setCreditsError(null);
    setVerbatimEmptyState(false);
    closeChoice();
    setStatus('reading');
    track('photo_upload_started', { source: uploadSource });
    await convertFrom(activeMode, 0, 0);
  };

  const convertFrom = async (
    activeMode: PhotoMode,
    startIndex: number,
    cardsSoFar: number
  ) => {
    let totalCards = cardsSoFar;

    try {
      for (let i = startIndex; i < photos.length; i += 1) {
        const photo = photos[i];
        const name = buildDeckName(photo, i, photos.length);
        const result = await convertOnePhoto(photo, name, activeMode);
        if ('error' in result) {
          setError(result.error);
          setStatus('idle');
          return;
        }
        if ('creditsExhausted' in result) {
          setCreditsError(result.creditsExhausted);
          setStatus('idle');
          return;
        }
        if ('consentRequired' in result) {
          askForConsent({
            from: 'photos',
            activeMode,
            startIndex: i,
            cardsSoFar: totalCards,
          });
          setStatus('idle');
          return;
        }
        if ('needsChoice' in result) {
          setPendingChoice({
            photoIndex: i,
            photo,
            name,
            prepared: result.prepared,
            result: result.needsChoice,
            cardsSoFar: totalCards,
          });
          setStatus('idle');
          return;
        }
        if ('noQuestions' in result) {
          setVerbatimEmptyState(true);
          setStatus('idle');
          track('photo_verbatim_no_questions');
          return;
        }
        totalCards += result.cardCount;
      }

      setCardCount(totalCards);
      setStatus('done');
    } catch {
      setError(t('photo.somethingBroke'));
      setStatus('idle');
    }
  };

  const handleConvert = () => runConversion(mode);

  const askForConsent = (resume: ResumeAfterConsent) => {
    queryClient.invalidateQueries({ queryKey: ['userLocals'] });
    setResumeAfterConsent(resume);
  };

  const resumeWithConsent = async () => {
    const resume = resumeAfterConsent;
    setResumeAfterConsent(null);
    if (resume == null) return;
    await queryClient.invalidateQueries({ queryKey: ['userLocals'] });
    if (resume.from === 'choice') {
      await buildFromChoice(resume.build);
      return;
    }
    setStatus('reading');
    await convertFrom(resume.activeMode, resume.startIndex, resume.cardsSoFar);
  };

  const buildFromChoice = async (build: PhotoBuildRequest) => {
    if (pendingChoice == null) return;
    setBuilding(true);
    setChoiceError(null);
    setChoiceCreditsError(null);
    let outcome: DeckOutcome;
    try {
      outcome = await requestDeck(
        pendingChoice.prepared,
        pendingChoice.name,
        mode,
        build
      );
    } catch {
      outcome = { error: t('photo.somethingBroke') };
    }
    if ('error' in outcome) {
      setChoiceError(outcome.error);
      setBuilding(false);
      return;
    }
    if ('creditsExhausted' in outcome) {
      setChoiceCreditsError(outcome.creditsExhausted);
      setBuilding(false);
      return;
    }
    if ('consentRequired' in outcome) {
      askForConsent({ from: 'choice', build });
      setBuilding(false);
      return;
    }
    if (!('cardCount' in outcome)) {
      setChoiceError(t('photo.genericReadError'));
      setBuilding(false);
      return;
    }
    const cardsSoFar = pendingChoice.cardsSoFar + outcome.cardCount;
    const nextIndex = pendingChoice.photoIndex + 1;
    closeChoice();
    if (nextIndex >= photos.length) {
      setCardCount(cardsSoFar);
      setStatus('done');
      return;
    }
    setStatus('reading');
    await convertFrom(mode, nextIndex, cardsSoFar);
  };

  const backToForm = () => {
    flushSync(closeChoice);
    convertButtonRef.current?.focus();
  };

  const replacePendingPhoto = (input: HTMLInputElement | null) => {
    if (pendingChoice != null) removePhoto(pendingChoice.photo.id);
    closeChoice();
    input?.click();
  };

  const retryWithGenerative = () => {
    setMode('generative');
    setVerbatimEmptyState(false);
    modeGroupRef.current?.scrollIntoView?.({
      behavior: 'smooth',
      block: 'start',
    });
    track('photo_verbatim_switch_to_generate');
    void runConversion('generative');
  };

  const renderConvertLabel = (): string => {
    if (status === 'reading') {
      return photoCount > 1
        ? t('photo.readingPhotos', { count: photoCount })
        : t('photo.readingPhoto');
    }
    return photoCount > 1
      ? t('photo.getCardsFromPhotos', { count: photoCount })
      : t('photo.getCards');
  };

  const renderSuccessLabel = (): string => {
    const cards = t('photo.cardCount', { count: cardCount });
    if (photoCount > 1) {
      return t('photo.successMultiple', { cards, photoCount });
    }
    return t('photo.successSingle', { cards });
  };

  return (
    <section className={pageStyles.page} aria-label={t('photo.title')}>
      <header>
        <h1 className={styles.title}>{t('photo.title')}</h1>
        <p className={styles.subtitle}>
          {t('photo.subtitle')}
          {data != null &&
            !isPaying &&
            (onThrowawayAddress ? (
              <>
                {' '}
                <ThrowawayEmailPhotoHint />
              </>
            ) : (
              t('photo.freePlanSuffix')
            ))}
        </p>
      </header>

      {resumeAfterConsent != null && (
        <ConsentModal
          purpose="photo"
          providerId={
            parseAiProviderId(data?.aiProviders?.chosen) ?? 'anthropic'
          }
          onAccept={() => void resumeWithConsent()}
          onDismiss={() => setResumeAfterConsent(null)}
        />
      )}

      {pendingChoice != null && (
        <PhotoChoiceView
          key={pendingChoice.photo.id}
          photo={{ previewUrl: pendingChoice.photo.previewUrl }}
          result={pendingChoice.result}
          building={building}
          error={choiceError}
          creditsError={choiceCreditsError}
          onBuild={(build) => void buildFromChoice(build)}
          onBack={backToForm}
          onRetake={() => replacePendingPhoto(cameraInputRef.current)}
          onChooseDifferent={() => replacePendingPhoto(fileInputRef.current)}
        />
      )}

      <fieldset
        className={pageStyles.form}
        disabled={status === 'reading'}
        hidden={pendingChoice != null}
      >
        <div data-section-card>
          <div className={pageStyles.cameraButtonContainer}>
            <button
              type="button"
              className={styles.btnPrimary}
              onClick={() => cameraInputRef.current?.click()}
            >
              {t('photo.takePhoto')}
            </button>
            <input
              ref={cameraInputRef}
              id="photo-camera-input"
              type="file"
              accept={PICKER_ACCEPT}
              capture="environment"
              onChange={handleCameraInput}
              hidden
            />
          </div>

          <p className={pageStyles.dropzoneLabel}>{t('photo.orPick')}</p>

          <label
            className={`${pageStyles.dropzone} ${dropHover ? pageStyles.dropActive : ''}`}
            htmlFor="photo-file-input"
            {...dragProps}
          >
            {photoCount === 0 ? (
              <>
                <span className={pageStyles.dropzoneTitle}>
                  {t('photo.dropTitle')}
                </span>
                <span className={pageStyles.dropzoneHint}>
                  {t('photo.dropHint')}
                </span>
              </>
            ) : (
              <>
                <span className={pageStyles.dropzoneTitle}>
                  {t('photo.addMoreTitle')}
                </span>
                <span className={pageStyles.dropzoneHint} role="status">
                  {t('photo.photosReady', { count: photoCount })}
                </span>
              </>
            )}
            <input
              ref={fileInputRef}
              id="photo-file-input"
              type="file"
              accept={PICKER_ACCEPT}
              multiple
              onChange={handleFileInput}
              className={styles.srOnly}
            />
          </label>

          {photoCount > 0 && (
            <ul
              className={pageStyles.thumbnailStrip}
              aria-label={t('photo.photosSelected', { count: photoCount })}
              data-hj-suppress
            >
              {photos.map((photo, index) => (
                <li key={photo.id} className={pageStyles.thumbnail}>
                  <img
                    src={photo.previewUrl}
                    alt={t('photo.photoAlt', { number: index + 1 })}
                    className={pageStyles.thumbnailImage}
                  />
                  <button
                    type="button"
                    className={pageStyles.thumbnailRemove}
                    aria-label={t('photo.removePhoto', {
                      number: index + 1,
                    })}
                    onClick={(e) => {
                      e.preventDefault();
                      removePhoto(photo.id);
                    }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className={pageStyles.row}>
            <label
              className={pageStyles.deckNameLabel}
              htmlFor="photo-deck-name"
            >
              {t('photo.deckName')}
            </label>
            <input
              id="photo-deck-name"
              type="text"
              value={deckName}
              onChange={(e) => setDeckName(e.target.value)}
              className={pageStyles.deckNameInput}
              data-hj-suppress
              placeholder={t('photo.deckNamePlaceholder')}
            />
          </div>
        </div>

        <div
          ref={modeGroupRef}
          data-section-card
          className={pageStyles.modeGroup}
          role="radiogroup"
          aria-label={t('photo.modeGroupLabel')}
        >
          <label className={pageStyles.modeOption}>
            <input
              type="radio"
              name="photo-mode"
              checked={mode === 'generative'}
              aria-labelledby="generate-title"
              aria-describedby="generate-hint"
              onChange={() => setMode('generative')}
            />
            <span id="generate-title" className={pageStyles.modeTitle}>
              {t('photo.generateLabel')}
            </span>
            <span id="generate-hint" className={pageStyles.modeHelper}>
              {t('photo.generateHelper')}
            </span>
          </label>
          <label className={pageStyles.modeOption}>
            <input
              type="radio"
              name="photo-mode"
              checked={mode === 'verbatim'}
              aria-labelledby="copy-title"
              aria-describedby="copy-hint"
              onChange={() => setMode('verbatim')}
            />
            <span id="copy-title" className={pageStyles.modeTitle}>
              {t('photo.copyLabel')}
            </span>
            <span id="copy-hint" className={pageStyles.modeHelper}>
              {t('photo.copyHelper')}
            </span>
          </label>
        </div>

        {mode === 'generative' && (
          <div data-section-card>
            <div className={pageStyles.row}>
              <label
                className={pageStyles.deckNameLabel}
                htmlFor="photo-card-count"
              >
                {t('photo.howManyCards')}
              </label>
              <input
                id="photo-card-count"
                aria-describedby="photo-count-hint"
                inputMode="numeric"
                type="number"
                min={MIN_CARDS}
                max={MAX_CARDS}
                value={targetCardCount}
                onChange={handleCardCountChange}
                className={pageStyles.deckNameInput}
              />
            </div>
            <p id="photo-count-hint" className={pageStyles.densityHint}>
              {t('photo.densityHint')}
            </p>
          </div>
        )}

        <div data-section-card>
          <label className={pageStyles.checkboxRow}>
            <span className={pageStyles.toggleSwitch}>
              <input
                type="checkbox"
                role="switch"
                aria-describedby="photo-source-hint"
                checked={includeSourceImage}
                onChange={(e) => setIncludeSourceImage(e.target.checked)}
              />
              <span className={pageStyles.toggleSwitchTrack} aria-hidden />
            </span>
            {t('photo.showSourceImage')}
          </label>
          <p id="photo-source-hint" className={pageStyles.densityHint}>
            {t('photo.showSourceHint')}
          </p>

          <label className={pageStyles.checkboxRow}>
            <span className={pageStyles.toggleSwitch}>
              <input
                type="checkbox"
                role="switch"
                aria-describedby="photo-mcq-hint"
                checked={isPaying && includeMcq}
                disabled={!isPaying}
                onChange={(e) => {
                  const next = e.target.checked;
                  setIncludeMcq(next);
                  if (typeof window !== 'undefined') {
                    window.localStorage.setItem(
                      MCQ_ENABLED_STORAGE_KEY,
                      String(next)
                    );
                  }
                }}
              />
              <span className={pageStyles.toggleSwitchTrack} aria-hidden />
            </span>
            {t('photo.includeMcq')}
          </label>
          <p id="photo-mcq-hint" className={pageStyles.densityHint}>
            {isPaying ? (
              t('photo.mcqPayingHint')
            ) : (
              <>
                <Link
                  to="/pricing?from=photo-mcq"
                  className={pageStyles.densityHintLink}
                >
                  {t('photo.upgrade')}
                </Link>
                {t('photo.mcqUpgradeHint')}
              </>
            )}
          </p>
        </div>

        {handoffNotice != null && (
          <div className={styles.notificationWarning}>
            {t('photo.handoffSkipped', handoffNotice)}
          </div>
        )}

        {creditsConfirmation != null && (
          <div
            className={styles.notificationSuccess}
            role="status"
            aria-live="polite"
          >
            {creditsConfirmation}
          </div>
        )}

        {error != null && (
          <div className={styles.notificationDanger} role="alert">
            {error}
          </div>
        )}

        {creditsError != null && (
          <div className={styles.notificationDanger} role="alert">
            {creditsError}{' '}
            <BuyCreditsButton source="credits_photo" variant="secondary" />
          </div>
        )}

        {status === 'done' && !verbatimEmptyState && (
          <div className={styles.notificationSuccess} role="status">
            {renderSuccessLabel()}
          </div>
        )}

        {verbatimEmptyState && (
          <div className={styles.notificationWarning}>
            {t('photo.noQuestionsFound')}{' '}
            <button
              type="button"
              className={pageStyles.switchModeLink}
              onClick={retryWithGenerative}
            >
              {t('photo.switchToGenerate')}
            </button>
            {t('photo.switchSuffix')}
          </div>
        )}

        <div className={pageStyles.footer}>
          <button
            type="button"
            className={styles.btnSecondary}
            onClick={reset}
            disabled={photoCount === 0 && status === 'idle'}
          >
            {t('photo.clear')}
          </button>
          <button
            type="button"
            ref={convertButtonRef}
            className={styles.btnPrimary}
            onClick={handleConvert}
            disabled={photoCount === 0 || status === 'reading'}
          >
            {renderConvertLabel()}
          </button>
        </div>
      </fieldset>
    </section>
  );
}

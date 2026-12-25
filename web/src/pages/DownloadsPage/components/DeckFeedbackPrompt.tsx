import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { track } from '../../../lib/analytics/track';
import type { EmojiFeedbackReceipt } from '../../../lib/backend/Backend';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import { useUserLocals } from '../../../lib/hooks/useUserLocals';
import styles from './DeckFeedbackPrompt.module.css';

const SUPPRESSED_UNTIL_KEY = '2anki_deck_feedback_suppressed_until';
const DAY_MS = 24 * 60 * 60 * 1000;
export const DISMISSED_SUPPRESSION_MS = 90 * DAY_MS;
export const ANSWERED_SUPPRESSION_MS = 180 * DAY_MS;
export const HAPPY_SCORE_ASK_EVENT = 'happy_score_ask_shown';
export const REASON_PICKED_EVENT = 'deck_feedback_reason_picked';
const FEEDBACK_PAGE = 'downloads/deck_done';
const POSITIVE_RATING = 5;
const NEGATIVE_RATING = 1;
const COMMENT_MAX = 2000;

export const NEGATIVE_REASONS = [
  { tag: 'wrong_or_missing_cards', labelKey: 'feedback.reasonWrongOrMissing' },
  { tag: 'empty_deck', labelKey: 'feedback.reasonEmptyDeck' },
  { tag: 'slow', labelKey: 'feedback.reasonSlow' },
  { tag: 'limit', labelKey: 'feedback.reasonLimit' },
  { tag: 'other', labelKey: 'feedback.reasonOther' },
] as const;

type ReasonTag = (typeof NEGATIVE_REASONS)[number]['tag'];

export function tagComment(reason: ReasonTag | null, comment: string): string {
  const text = comment.slice(0, COMMENT_MAX).trim();
  if (reason == null) return text;
  return text.length > 0 ? `[${reason}] ${text}` : `[${reason}]`;
}

export interface DeckFeedbackContext {
  jobId?: number | null;
  uploadId?: number | null;
  inputFormat?: string | null;
}

interface DeckFeedbackPromptProps {
  context?: DeckFeedbackContext;
  onAnswerInProgressChange?: (inProgress: boolean) => void;
}

type Stage =
  | { kind: 'prompt' }
  | { kind: 'follow-up'; rating: number }
  | { kind: 'sending' }
  | { kind: 'sent'; rating: number; email: string | null }
  | { kind: 'error'; retry: () => void };

function suppressFor(durationMs: number): void {
  try {
    const until = Date.now() + durationMs;
    localStorage.setItem(SUPPRESSED_UNTIL_KEY, String(until));
  } catch {
    // localStorage may be disabled. Best-effort suppression only.
  }
}

export function isDeckFeedbackSuppressed(): boolean {
  try {
    const raw = localStorage.getItem(SUPPRESSED_UNTIL_KEY);
    if (raw == null) return false;
    const until = Number.parseInt(raw, 10);
    if (!Number.isFinite(until)) return false;
    return until > Date.now();
  } catch {
    return false;
  }
}

export function DeckFeedbackPrompt({
  context,
  onAnswerInProgressChange,
}: Readonly<DeckFeedbackPromptProps>) {
  const { t } = useTranslation('downloadsx');
  const { data: userLocals } = useUserLocals();
  const userEmail = userLocals?.user?.email;
  const [stage, setStage] = useState<Stage>({ kind: 'prompt' });
  const [comment, setComment] = useState('');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState<ReasonTag | null>(null);
  const [suppressedWhenOpened] = useState(isDeckFeedbackSuppressed);
  const [dismissed, setDismissed] = useState(false);
  const tapSave = useRef<Promise<EmojiFeedbackReceipt | null> | null>(null);
  const recordedReasons = useRef(new Set<ReasonTag>());

  const askedJobId = context?.jobId ?? null;
  const askedUploadId = context?.uploadId ?? null;
  useEffect(() => {
    if (suppressedWhenOpened) return;
    track(HAPPY_SCORE_ASK_EVENT, {
      job_id: askedJobId,
      upload_id: askedUploadId,
    });
  }, [suppressedWhenOpened, askedJobId, askedUploadId]);

  useEffect(() => {
    if (userEmail) {
      setEmail((prev) => (prev === '' ? userEmail : prev));
    }
  }, [userEmail]);

  if (suppressedWhenOpened || dismissed) return null;

  const handleDismiss = () => {
    suppressFor(DISMISSED_SUPPRESSION_MS);
    onAnswerInProgressChange?.(false);
    setDismissed(true);
  };

  const sendRating = async (rating: number, withComment?: string) => {
    const trimmedEmail = email.trim();
    const replyEmail = trimmedEmail.length > 0 ? trimmedEmail : null;
    const commentText =
      withComment != null && withComment.length > 0 ? withComment : undefined;
    setStage({ kind: 'sending' });
    try {
      const receipt = await tapSave.current;
      if (receipt != null) {
        if (commentText != null || replyEmail != null) {
          await get2ankiApi().followUpEmojiFeedback(
            receipt,
            commentText,
            replyEmail ?? undefined
          );
        }
      } else {
        await get2ankiApi().submitEmojiFeedback(
          rating,
          FEEDBACK_PAGE,
          commentText,
          replyEmail ?? undefined,
          context
        );
      }
      suppressFor(ANSWERED_SUPPRESSION_MS);
      onAnswerInProgressChange?.(false);
      setStage({ kind: 'sent', rating, email: replyEmail });
    } catch {
      setStage({
        kind: 'error',
        retry: () => sendRating(rating, withComment),
      });
    }
  };

  const saveTap = (rating: number) => {
    if (tapSave.current != null) return;
    onAnswerInProgressChange?.(true);
    track('deck_feedback_tapped', { rating });
    tapSave.current = get2ankiApi()
      .submitEmojiFeedback(rating, FEEDBACK_PAGE, undefined, undefined, context)
      .then((receipt) => {
        suppressFor(ANSWERED_SUPPRESSION_MS);
        return receipt;
      })
      .catch(() => null);
  };

  const handlePositive = () => {
    saveTap(POSITIVE_RATING);
    setStage({ kind: 'follow-up', rating: POSITIVE_RATING });
  };

  const handleNegative = () => {
    saveTap(NEGATIVE_RATING);
    setStage({ kind: 'follow-up', rating: NEGATIVE_RATING });
  };

  const toggleReason = (tag: ReasonTag) => {
    if (reason === tag) {
      setReason(null);
      return;
    }
    setReason(tag);
    if (recordedReasons.current.has(tag)) return;
    recordedReasons.current.add(tag);
    track(REASON_PICKED_EVENT, {
      reason: tag,
      job_id: askedJobId,
      upload_id: askedUploadId,
    });
  };

  const reasonFor = (rating: number): ReasonTag | null =>
    rating === NEGATIVE_RATING ? reason : null;

  const handleSend = (rating: number) => {
    void sendRating(rating, tagComment(reasonFor(rating), comment));
  };

  const handleSkip = (rating: number) => {
    void sendRating(rating, tagComment(reasonFor(rating), ''));
  };

  return (
    <aside className={styles.card} aria-label={t('feedback.ariaLabel')}>
      <button
        type="button"
        className={styles.close}
        onClick={handleDismiss}
        aria-label={t('feedback.dismiss')}
      >
        ×
      </button>

      {stage.kind === 'prompt' && (
        <>
          <p className={styles.prompt}>{t('feedback.prompt')}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={handlePositive}
            >
              {t('feedback.yes')}
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={handleNegative}
            >
              {t('feedback.somethingOff')}
            </button>
          </div>
        </>
      )}

      {stage.kind === 'follow-up' && (
        <>
          <label className={styles.prompt} htmlFor="deck-feedback-comment">
            {stage.rating === POSITIVE_RATING
              ? t('feedback.followUpPositive')
              : t('feedback.followUpNegative')}
          </label>
          {stage.rating === NEGATIVE_RATING && (
            <div className={styles.reasons}>
              {NEGATIVE_REASONS.map((item) => (
                <button
                  key={item.tag}
                  type="button"
                  className={`${styles.reason} ${reason === item.tag ? styles.reasonSelected : ''}`}
                  aria-pressed={reason === item.tag}
                  onClick={() => toggleReason(item.tag)}
                >
                  {t(item.labelKey)}
                </button>
              ))}
            </div>
          )}
          <textarea
            id="deck-feedback-comment"
            className={styles.textarea}
            placeholder={
              stage.rating === POSITIVE_RATING
                ? t('feedback.placeholderPositive')
                : t('feedback.placeholderNegative')
            }
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
            maxLength={COMMENT_MAX}
          />
          <label className={styles.emailLabel} htmlFor="deck-feedback-email">
            {t('feedback.emailPlaceholder')}
          </label>
          <input
            id="deck-feedback-email"
            type="email"
            className={styles.email}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={254}
            autoComplete="email"
            data-hj-suppress
          />
          <p className={styles.emailHint}>{t('feedback.emailHint')}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => handleSend(stage.rating)}
            >
              {t('feedback.send')}
            </button>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => handleSkip(stage.rating)}
            >
              {t('feedback.skip')}
            </button>
          </div>
        </>
      )}

      {stage.kind === 'sending' && (
        <p className={styles.status}>{t('feedback.sending')}</p>
      )}

      {stage.kind === 'sent' && (
        <>
          <p className={styles.status}>
            {stage.rating === NEGATIVE_RATING
              ? t('feedback.negativeNextStep')
              : t('feedback.received')}
          </p>
          {stage.rating === NEGATIVE_RATING && stage.email != null && (
            <p className={styles.status}>
              {t('feedback.negativeReply', { email: stage.email })}
            </p>
          )}
        </>
      )}

      {stage.kind === 'error' && (
        <>
          <p className={styles.status}>{t('feedback.error')}</p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={stage.retry}
            >
              {t('feedback.tryAgain')}
            </button>
          </div>
        </>
      )}
    </aside>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { track } from '../../../lib/analytics/track';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import styles from './HeardAboutPrompt.module.css';

const DETAIL_MAX = 200;

export const HEARD_ABOUT_CHOICES = [
  { source: 'friend_or_classmate', labelKey: 'sourceFriend' },
  { source: 'teacher_or_course', labelKey: 'sourceTeacher' },
  { source: 'youtube_or_tiktok', labelKey: 'sourceVideo' },
  { source: 'search', labelKey: 'sourceSearch' },
  { source: 'ai_assistant', labelKey: 'sourceAi' },
  { source: 'other', labelKey: 'sourceOther' },
] as const;

type HeardAboutSource = (typeof HEARD_ABOUT_CHOICES)[number]['source'];

type Stage =
  | { kind: 'ask' }
  | { kind: 'detail'; source: HeardAboutSource }
  | { kind: 'sending'; source: HeardAboutSource }
  | { kind: 'saved' }
  | { kind: 'error'; source: HeardAboutSource }
  | { kind: 'closed' };

export function HeardAboutPrompt() {
  const { t } = useTranslation('heardAbout');
  const [stage, setStage] = useState<Stage>({ kind: 'ask' });
  const [detail, setDetail] = useState('');
  const answerSaved = useRef<Promise<boolean> | null>(null);
  const askTracked = useRef(false);

  useEffect(() => {
    if (askTracked.current) return;
    askTracked.current = true;
    track('heard_about_asked');
  }, []);

  if (stage.kind === 'closed') return null;

  const choose = (source: HeardAboutSource) => {
    answerSaved.current = get2ankiApi()
      .answerHeardAbout(source)
      .then(
        () => true,
        () => false
      );
    setStage({ kind: 'detail', source });
  };

  const close = () => {
    if (stage.kind === 'ask') {
      get2ankiApi()
        .answerHeardAbout(null)
        .catch(() => undefined);
    }
    setStage({ kind: 'closed' });
  };

  const sendDetail = async (source: HeardAboutSource) => {
    const text = detail.trim();
    setStage({ kind: 'sending', source });
    try {
      const saved = await answerSaved.current;
      if (saved !== true) {
        await get2ankiApi().answerHeardAbout(source);
        answerSaved.current = Promise.resolve(true);
      }
      if (text.length > 0) {
        await get2ankiApi().addHeardAboutDetail(text);
      }
      setStage({ kind: 'saved' });
    } catch {
      setStage({ kind: 'error', source });
    }
  };

  return (
    <aside className={styles.card} aria-label={t('ariaLabel')}>
      <button
        type="button"
        className={styles.close}
        onClick={close}
        aria-label={t('close')}
      >
        ×
      </button>

      {stage.kind === 'ask' && (
        <>
          <p className={styles.prompt}>{t('prompt')}</p>
          <div className={styles.choices}>
            {HEARD_ABOUT_CHOICES.map((choice) => (
              <button
                key={choice.source}
                type="button"
                className={styles.choice}
                onClick={() => choose(choice.source)}
              >
                {t(choice.labelKey)}
              </button>
            ))}
          </div>
        </>
      )}

      {(stage.kind === 'detail' || stage.kind === 'sending') && (
        <>
          <label className={styles.prompt} htmlFor="heard-about-detail">
            {t('detailLabel')}
          </label>
          <input
            id="heard-about-detail"
            type="text"
            className={styles.detail}
            placeholder={t('detailPlaceholder')}
            value={detail}
            onChange={(e) => setDetail(e.target.value)}
            maxLength={DETAIL_MAX}
            data-hj-suppress
          />
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              disabled={stage.kind === 'sending'}
              onClick={() => void sendDetail(stage.source)}
            >
              {t('send')}
            </button>
          </div>
        </>
      )}

      {stage.kind === 'saved' && (
        <p className={styles.status} role="status">
          {t('saved')}
        </p>
      )}

      {stage.kind === 'error' && (
        <>
          <p className={styles.status} role="alert">
            {t('error')}
          </p>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => void sendDetail(stage.source)}
            >
              {t('tryAgain')}
            </button>
          </div>
        </>
      )}
    </aside>
  );
}

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AiProviderChange } from '../../../../components/AiProviderChange/AiProviderChange';
import {
  storedAiProviderIsGone,
  type AiProvidersSession,
} from '../../../../lib/aiProvider/aiProviders';
import { useAiProviderSaving } from '../../../../lib/aiProvider/aiProviderSave';
import { useAiSwitchMarker } from '../../../../lib/data_layer/aiConsent';
import { track } from '../../../../lib/analytics/track';
import { isImeComposing } from '../../../../lib/keyboard/isImeComposing';
import {
  preselectedWordLayout,
  type WordLayoutPick,
  type WordLayoutPrompt,
} from '../../../../lib/upload/wordLayout';
import formStyles from './UploadForm.module.css';
import styles from './WordLayoutPicker.module.css';

export type WordLayoutPlan = 'anon' | 'free' | 'paying';

const NAME_SLOT = '⁣filename⁣';

const WORD_DOCS_HREF = '/documentation/reference/file-formats/';

interface Props {
  icon: ReactNode;
  filename: string;
  prompt: WordLayoutPrompt;
  plan: WordLayoutPlan;
  claudeOffered: boolean;
  aiProviderName: string;
  aiProviders?: AiProvidersSession | null;
  uploadAiOn?: boolean;
  canRemember: boolean;
  reopenedFromDeck?: boolean;
  busy: boolean;
  onPick?: (pick: WordLayoutPick) => void;
  onMake: (pick: WordLayoutPick, remember: boolean) => void;
  onKeepAsIs: () => void;
  onDifferentFile: () => void;
  noFitOffer?: ReactNode;
}

function WithFilename({
  text,
  filename,
}: Readonly<{ text: string; filename: string }>) {
  const [before, after = ''] = text.split(NAME_SLOT);
  return (
    <>
      {before}
      <span className={styles.filename} data-hj-suppress>
        {filename}
      </span>
      {after}
    </>
  );
}

export function wordLayoutLabelKey(layout: WordLayoutPick): string {
  return `wordLayout:options.${layout}`;
}

export default function WordLayoutPicker({
  icon,
  filename,
  prompt,
  plan,
  claudeOffered,
  aiProviderName,
  aiProviders,
  uploadAiOn = false,
  canRemember,
  reopenedFromDeck = false,
  busy,
  onPick,
  onMake,
  onKeepAsIs,
  onDifferentFile,
  noFitOffer,
}: Readonly<Props>) {
  const { t } = useTranslation(['wordLayout', 'account']);
  const name = useId();
  const titleRef = useRef<HTMLParagraphElement>(null);
  const layouts = prompt.layouts;
  const fits = layouts.length > 0;
  const preselected: WordLayoutPick | null = preselectedWordLayout(prompt);
  const [chosen, setChosen] = useState<WordLayoutPick | null>(
    fits ? preselected : null
  );
  const [remember, setRemember] = useState(false);
  const savingProvider = useAiProviderSaving();
  const switchMarker = useAiSwitchMarker();
  const consentNow = `${aiProviderName}:${switchMarker}`;
  const [consentFor, setConsentFor] = useState(consentNow);
  if (consentFor !== consentNow) {
    setConsentFor(consentNow);
    if (chosen === 'claude') setChosen(preselected);
  }

  useEffect(() => {
    titleRef.current?.focus();
  }, [fits]);

  const shownFor = useRef<WordLayoutPrompt | null>(null);
  useEffect(() => {
    if (shownFor.current === prompt) return;
    shownFor.current = prompt;
    track('word_layout_choice_shown', {
      offered: layouts.map((offer) => offer.layout),
      preselected: fits ? preselected : null,
      claude_offered: claudeOffered,
      plan,
    });
  }, [prompt, layouts, fits, preselected, claudeOffered, plan]);

  const differentFile = () => {
    track('word_layout_different_file', { plan });
    onDifferentFile();
  };

  const nameText = (key: string) =>
    t(key, {
      count: prompt.blankCount,
      filename: NAME_SLOT,
      interpolation: { escapeValue: false },
    });

  if (!fits) {
    return (
      <div className={formStyles.stateContent}>
        {icon}
        <p className={formStyles.emptyTitle} ref={titleRef} tabIndex={-1}>
          {t('noFitTitle')}
        </p>
        <p className={formStyles.emptyBody}>
          <WithFilename text={nameText('noFitBody')} filename={filename} />
        </p>
        <p className={formStyles.emptyBody}>
          {t('noFitHowTo')}{' '}
          <Link
            to={WORD_DOCS_HREF}
            onClick={() => track('word_layout_docs_opened', { plan })}
          >
            {t('noFitDocs')}
          </Link>
        </p>
        <button
          type="button"
          className={`${formStyles.rescueButton} ${styles.primary}`}
          disabled={busy}
          aria-busy={busy}
          onClick={() => {
            if (busy) return;
            track('word_layout_kept_as_is', { plan });
            onKeepAsIs();
          }}
        >
          {busy ? t('making') : t('keepAsIs')}
        </button>
        <div className={styles.links}>
          <button
            type="button"
            className={formStyles.resetLink}
            onClick={differentFile}
          >
            {t('differentFile')}
          </button>
        </div>
        {noFitOffer}
      </div>
    );
  }

  const sampleSide = (text: string) =>
    text.trim() === '' ? t('imageStandIn') : text;

  const waitsForProvider = chosen === 'claude' && savingProvider;

  const make = () => {
    if (chosen == null || busy || waitsForProvider) return;
    const remembered = remember && chosen !== 'claude';
    track('word_layout_chosen', {
      layout: chosen,
      preselected: chosen === preselected,
      remembered,
      plan,
    });
    onMake(chosen, remembered);
  };

  // The picker sits inside the upload form, so Enter on an option would
  // otherwise submit that form and send the original upload again. Enter on a
  // radio does what "Make my deck" does instead, but only on the layout that
  // is chosen. Enter on the remember box or the Claude option only stops the
  // submit: saving a preference or spending credits takes the explicit button.
  // make() acts on `chosen`, so the focused radio must be that same layout.
  const makeOnEnter = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (event.key !== 'Enter') return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.type !== 'radio' && target.type !== 'checkbox') return;
    event.preventDefault();
    if (event.repeat || isImeComposing(event)) return;
    if (target.type !== 'radio') return;
    if (target.value === 'claude' || chosen === 'claude') return;
    if (target.value !== chosen) return;
    make();
  };

  const optionRow = (
    pick: WordLayoutPick,
    hint: ReactNode,
    fromTheFile: boolean
  ) => {
    const labelId = `${name}-${pick}-label`;
    const hintId = `${name}-${pick}-hint`;
    return (
      <label
        key={pick}
        className={`${styles.option} ${chosen === pick ? styles.optionSelected : ''}`}
      >
        <input
          type="radio"
          name={name}
          value={pick}
          checked={chosen === pick}
          onChange={() => {
            setChosen(pick);
            onPick?.(pick);
          }}
          aria-labelledby={labelId}
          aria-describedby={hintId}
        />
        <span className={styles.optionText}>
          <span className={styles.optionLabel} id={labelId}>
            {t(`options.${pick}`)}
          </span>
          <span
            className={styles.sample}
            id={hintId}
            data-hj-suppress={fromTheFile ? true : undefined}
          >
            {hint}
          </span>
        </span>
      </label>
    );
  };

  return (
    <div className={formStyles.stateContent}>
      {icon}
      <p className={formStyles.emptyTitle} ref={titleRef} tabIndex={-1}>
        {reopenedFromDeck ? t('switchTitle') : t('title')}
      </p>
      <p className={formStyles.emptyBody}>
        <WithFilename
          text={nameText(reopenedFromDeck ? 'switchBody' : 'body')}
          filename={filename}
        />
      </p>
      {prompt.savedLayout != null && (
        <p className={formStyles.emptyBody}>
          {t('savedMissed', {
            layout: t(`options.${prompt.savedLayout}`),
          })}
        </p>
      )}
      {plan === 'free' && (
        <p className={formStyles.emptyBody}>{t('freeLimit')}</p>
      )}
      <fieldset className={styles.picker} onKeyDown={makeOnEnter}>
        <legend className={styles.legend}>{t('legend')}</legend>
        <div className={styles.options}>
          {layouts.map((offer) =>
            optionRow(
              offer.layout,
              <>
                <span className={styles.sampleFront}>
                  {sampleSide(offer.sample.front)}
                </span>
                <span aria-hidden="true"> → </span>
                <span>{sampleSide(offer.sample.back)}</span>
              </>,
              true
            )
          )}
          {claudeOffered &&
            optionRow(
              'claude',
              storedAiProviderIsGone(aiProviders)
                ? t('account:aiProvider.storedGone')
                : t('claudeHint', { provider: aiProviderName }),
              false
            )}
          {claudeOffered && (
            <div className={styles.providerChange}>
              <AiProviderChange
                aiProviders={aiProviders}
                trigger="change"
                disabled={busy}
                uploadAiOn={uploadAiOn || chosen === 'claude'}
              />
            </div>
          )}
        </div>
        {canRemember && (
          <div className={styles.remember}>
            <label className={styles.rememberLabel}>
              <input
                type="checkbox"
                checked={remember && chosen !== 'claude'}
                disabled={chosen === 'claude'}
                onChange={(event) => setRemember(event.target.checked)}
              />
              {prompt.savedLayout == null
                ? t('remember')
                : t('rememberInstead')}
            </label>
            <p className={styles.rememberHint}>{t('rememberHint')}</p>
          </div>
        )}
      </fieldset>
      <button
        type="button"
        className={`${formStyles.rescueButton} ${styles.primary}`}
        disabled={busy || waitsForProvider}
        aria-disabled={chosen == null ? true : undefined}
        aria-busy={busy}
        aria-describedby={chosen == null ? `${name}-choose-first` : undefined}
        onClick={make}
      >
        {busy ? t('making') : t('make')}
      </button>
      {chosen == null && (
        <p className={formStyles.emptyBody} id={`${name}-choose-first`}>
          {t('chooseFirst')}
        </p>
      )}
      <p className={formStyles.emptyBody}>{t('noAnswers')}</p>
      <div className={styles.links}>
        <button
          type="button"
          className={formStyles.resetLink}
          onClick={() => {
            track('word_layout_kept_as_is', { plan });
            onKeepAsIs();
          }}
        >
          {t('keepAsIs')}
        </button>
        <button
          type="button"
          className={formStyles.resetLink}
          onClick={differentFile}
        >
          {t('differentFile')}
        </button>
      </div>
    </div>
  );
}

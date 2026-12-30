import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { BuyCreditsButton } from '../../components/BuyCreditsButton/BuyCreditsButton';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import styles from '../../styles/shared.module.css';
import css from './PhotoChoiceView.module.css';
import {
  deckOptions,
  initialSelection,
  selectedCardCount,
  selectionModeFor,
  type PhotoChoiceOption,
  type PhotoNeedsChoice,
  type PhotoOptionId,
} from './photoChoice';

export const MAX_INSTRUCTION_LENGTH = 500;

export interface PhotoBuildRequest {
  choice?: string;
  instruction?: string;
}

interface PhotoChoiceViewProps {
  photo: { previewUrl: string };
  result: PhotoNeedsChoice;
  building: boolean;
  error: ReactNode;
  creditsError: string | null;
  onBuild: (request: PhotoBuildRequest) => void;
  onBack: () => void;
  onRetake: () => void;
  onChooseDifferent: () => void;
}

const SOMETHING_ELSE = 'something_else';

function OptionRow({
  option,
  type,
  checked,
  suggested,
  showCount,
  disabled,
  onChange,
}: {
  option: PhotoChoiceOption;
  type: 'radio' | 'checkbox';
  checked: boolean;
  suggested: boolean;
  showCount: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation('tools');
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const tagId = `${baseId}-tag`;
  const descriptionId = `${baseId}-description`;
  return (
    <label className={css.option}>
      <input
        type={type}
        name={type === 'radio' ? 'photo-choice' : undefined}
        value={option.id}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-labelledby={suggested ? `${titleId} ${tagId}` : titleId}
        aria-describedby={descriptionId}
        className={css.control}
      />
      <span className={css.optionText} data-hj-suppress>
        <span className={css.optionTitleRow}>
          <span id={titleId} className={css.optionTitle}>
            {option.title}
          </span>
          {suggested && (
            <span id={tagId} className={css.tag}>
              {t('photo.choice.suggested')}
            </span>
          )}
        </span>
        <span id={descriptionId} className={css.optionDescription}>
          {option.description}
        </span>
      </span>
      {showCount && (
        <span className={css.count}>
          {t('photo.cardCount', { count: option.estimatedCards })}
        </span>
      )}
    </label>
  );
}

export function PhotoChoiceView({
  photo,
  result,
  building,
  error,
  creditsError,
  onBuild,
  onBack,
  onRetake,
  onChooseDifferent,
}: PhotoChoiceViewProps) {
  const { t } = useTranslation('tools');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const textFoundId = useId();
  const instructionId = useId();
  const instructionHintId = useId();

  const buildable = deckOptions(result.options);
  const elsewhere = result.options.filter((o) => o.route !== 'deck');
  const mode = selectionModeFor(buildable.map((o) => o.id));
  const [selected, setSelected] = useState<PhotoOptionId[]>(() =>
    initialSelection(result.options, result.suggestedOptionId)
  );
  const [somethingElse, setSomethingElse] = useState(false);
  const [instruction, setInstruction] = useState('');

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const trimmedInstruction = instruction.trim();
  const usesInstruction = result.nothingToStudy || somethingElse;
  const cardCount = usesInstruction
    ? 0
    : selectedCardCount(buildable, selected);
  const selectedOption = buildable.find((o) => o.id === selected[0]);
  const sampleCard =
    mode === 'single' && !somethingElse ? selectedOption?.sampleCard : null;

  const canBuild = usesInstruction
    ? trimmedInstruction.length > 0
    : selected.length > 0;

  const build = () => {
    if (!canBuild || building) return;
    if (usesInstruction) {
      onBuild({ instruction: trimmedInstruction });
      return;
    }
    onBuild({ choice: selected.join(',') });
  };

  const buildLabel = (): string => {
    if (building) return t('photo.choice.making');
    if (result.nothingToStudy) return t('photo.choice.retryWithNote');
    if (cardCount > 0) return t('photo.choice.make', { count: cardCount });
    return t('photo.choice.makeCards');
  };

  const pickSingle = (id: PhotoOptionId) => {
    setSomethingElse(false);
    setSelected([id]);
  };

  const togglePart = (id: PhotoOptionId, checked: boolean) => {
    setSelected((current) => {
      const without = current.filter((value) => value !== id);
      if (!checked) return without;
      return buildable
        .map((o) => o.id)
        .filter((value) => value === id || without.includes(value));
    });
  };

  const instructionBox = (label: string, hint: string) => (
    <div className={css.instruction}>
      <label htmlFor={instructionId} className={css.instructionLabel}>
        {label}
      </label>
      <textarea
        id={instructionId}
        className={css.textarea}
        value={instruction}
        maxLength={MAX_INSTRUCTION_LENGTH}
        rows={3}
        disabled={building}
        aria-describedby={instructionHintId}
        onChange={(e) => setInstruction(e.target.value)}
      />
      <p id={instructionHintId} className={css.hint}>
        {hint}
      </p>
    </div>
  );

  const showBuildButton = result.nothingToStudy || buildable.length > 0;

  return (
    <section className={css.layout} aria-labelledby={headingId}>
      <div className={css.photoColumn} data-hj-suppress>
        <img
          src={photo.previewUrl}
          alt={t('photo.choice.photoAlt')}
          className={css.photo}
        />
      </div>

      <div className={css.choiceColumn}>
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className={css.heading}
        >
          {result.nothingToStudy
            ? t('photo.choice.nothingHeading')
            : t('photo.choice.heading')}
        </h2>
        {result.seen.length > 0 && (
          <p className={css.seen} data-hj-suppress dir="auto">
            {result.seen}
          </p>
        )}

        {result.extractedText.length > 0 && (
          <div className={css.textFound}>
            <h3 id={textFoundId} className={css.subheading}>
              {t('photo.choice.textFound')}
            </h3>
            <p
              className={css.extracted}
              data-hj-suppress
              dir="auto"
              role="region"
              aria-labelledby={textFoundId}
              tabIndex={0}
            >
              {result.extractedText}
            </p>
          </div>
        )}

        {result.nothingToStudy ? (
          <>
            <div className={css.retryActions}>
              <button
                type="button"
                className={`${styles.btnSecondary} ${css.retake}`}
                onClick={onRetake}
                disabled={building}
              >
                {t('photo.choice.retake')}
              </button>
              <button
                type="button"
                className={styles.btnSecondary}
                onClick={onChooseDifferent}
                disabled={building}
              >
                {t('photo.choice.chooseDifferent')}
              </button>
            </div>
            {instructionBox(
              t('photo.choice.expectedLabel'),
              t('photo.choice.expectedHint')
            )}
          </>
        ) : (
          buildable.length > 0 && (
            <fieldset className={css.fieldset}>
              <legend className={css.legend}>
                {mode === 'single'
                  ? t('photo.choice.singleLegend')
                  : t('photo.choice.multipleLegend')}
              </legend>
              {buildable.map((option) => (
                <OptionRow
                  key={option.id}
                  option={option}
                  type={mode === 'single' ? 'radio' : 'checkbox'}
                  checked={
                    !(mode === 'single' && somethingElse) &&
                    selected.includes(option.id)
                  }
                  suggested={
                    mode === 'single' && option.id === result.suggestedOptionId
                  }
                  showCount={mode === 'multiple'}
                  disabled={building}
                  onChange={(checked) =>
                    mode === 'single'
                      ? pickSingle(option.id)
                      : togglePart(option.id, checked)
                  }
                />
              ))}
              {mode === 'single' && (
                <label className={css.option}>
                  <input
                    type="radio"
                    name="photo-choice"
                    value={SOMETHING_ELSE}
                    checked={somethingElse}
                    disabled={building}
                    onChange={() => setSomethingElse(true)}
                    className={css.control}
                  />
                  <span className={css.optionTitle}>
                    {t('photo.choice.somethingElse')}
                  </span>
                </label>
              )}
              {mode === 'single' &&
                somethingElse &&
                instructionBox(
                  t('photo.choice.instructionLabel'),
                  t('photo.choice.instructionHint')
                )}
            </fieldset>
          )
        )}

        {sampleCard != null && (
          <div className={css.sample}>
            <h3 className={css.subheading}>{t('photo.choice.firstCard')}</h3>
            <dl className={css.sampleCard} data-hj-suppress>
              <dt>{t('photo.choice.cardFront')}</dt>
              <dd dir="auto">{sampleCard.front}</dd>
              <dt>{t('photo.choice.cardBack')}</dt>
              <dd dir="auto">{sampleCard.back}</dd>
            </dl>
          </div>
        )}

        {elsewhere.length > 0 && (
          <ul className={css.elsewhere}>
            {elsewhere.map((option) => (
              <li key={option.id} className={css.elsewhereRow}>
                <span className={css.optionText} data-hj-suppress>
                  <span className={css.optionTitle}>{option.title}</span>
                  <span className={css.optionDescription}>
                    {option.description}
                  </span>
                </span>
                <Link to="/image-occlusion" className={styles.btnSecondary}>
                  {t('photo.choice.openImageOcclusion')}
                </Link>
              </li>
            ))}
          </ul>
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

        <div className={css.actions}>
          <button
            type="button"
            className={styles.btnSecondary}
            onClick={onBack}
            disabled={building}
          >
            {t('photo.choice.backToForm')}
          </button>
          {showBuildButton && (
            <button
              type="button"
              className={`${styles.btnPrimary} ${styles.btnInline}`}
              onClick={build}
              disabled={!canBuild || building}
            >
              {buildLabel()}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

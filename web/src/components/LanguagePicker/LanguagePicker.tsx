import { type ChangeEvent, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { track } from '../../lib/analytics/track';
import {
  LANGUAGE_ENDONYMS,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from '../../lib/i18n';
import { scheduleSync } from '../../lib/data_layer/userPreferencesSync';
import ChevronRightIcon from '../icons/ChevronRightIcon';
import GlobeIcon from '../icons/GlobeIcon';
import styles from './LanguagePicker.module.css';

interface LanguagePickerProps {
  readonly variant?: 'compact' | 'labeled' | 'menu';
}

function isSupportedLanguage(value: string): value is SupportedLanguage {
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

export function LanguagePicker({ variant = 'compact' }: LanguagePickerProps) {
  const { t, i18n } = useTranslation();
  const selectId = useId();
  const resolved = i18n.resolvedLanguage ?? i18n.language;
  const current = isSupportedLanguage(resolved) ? resolved : 'en';

  function handleChange(event: ChangeEvent<HTMLSelectElement>) {
    const next = event.target.value;
    if (!isSupportedLanguage(next)) {
      return;
    }
    i18n.changeLanguage(next);
    scheduleSync();
    track('language_changed', { language: next });
  }

  const options: { value: SupportedLanguage; label: string }[] =
    SUPPORTED_LANGUAGES.map((value) => ({
      value,
      label: LANGUAGE_ENDONYMS[value],
    }));

  if (variant !== 'compact') {
    const inMenu = variant === 'menu';
    return (
      <div className={inMenu ? styles.menuRow : styles.labeledRow}>
        <div>
          <label htmlFor={selectId} className={styles.rowLabel}>
            {t('language.label')}
          </label>
          {!inMenu && (
            <p className={styles.rowDescription}>{t('language.description')}</p>
          )}
        </div>
        <div className={styles.field}>
          <span className={styles.globe} aria-hidden="true">
            <GlobeIcon width={14} height={14} />
          </span>
          <select
            id={selectId}
            className={styles.select}
            value={current}
            onChange={handleChange}
          >
            {options.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <ChevronRightIcon width={16} height={16} className={styles.chevron} />
        </div>
      </div>
    );
  }

  return (
    <div className={`${styles.selectWrap} ${styles.compact}`}>
      <span className={styles.globe} aria-hidden="true">
        <GlobeIcon width={13} height={13} />
      </span>
      <select
        className={styles.select}
        value={current}
        onChange={handleChange}
        aria-label={t('language.picker')}
      >
        {options.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

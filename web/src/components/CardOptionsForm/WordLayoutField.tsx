import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  fetchWordLayoutPreference,
  saveWordLayoutPreference,
} from '../../lib/data_layer/userPreferencesSync';
import {
  readSavedWordLayout,
  WORD_LAYOUT_RULES,
  type SavedWordLayout,
} from '../../lib/upload/wordLayout';
import fieldStyles from './CardOptionsForm.module.css';

export default function WordLayoutField() {
  const { t } = useTranslation('wordLayout');
  const [value, setValue] = useState<SavedWordLayout>('auto');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    void fetchWordLayoutPreference().then((stored) => {
      if (!live) return;
      setValue(readSavedWordLayout(stored));
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className={fieldStyles.section} id="word-layout">
      <label htmlFor="word-layout-select" className={fieldStyles.sectionLabel}>
        {t('cardOptions.label')}
      </label>
      <select
        id="word-layout-select"
        className={fieldStyles.deckSelect}
        value={value}
        disabled={!loaded}
        aria-describedby="word-layout-help"
        onChange={(event) => {
          const next = readSavedWordLayout(event.target.value);
          setValue(next);
          void saveWordLayoutPreference(next);
        }}
      >
        <option value="auto">{t('cardOptions.auto')}</option>
        {WORD_LAYOUT_RULES.map((layout) => (
          <option key={layout} value={layout}>
            {t(`options.${layout}`)}
          </option>
        ))}
      </select>
      <p id="word-layout-help" className={fieldStyles.sectionHint}>
        {t('cardOptions.help')}
      </p>
    </div>
  );
}

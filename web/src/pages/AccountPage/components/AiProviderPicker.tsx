import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import pickerStyles from '../../../components/LanguagePicker/LanguagePicker.module.css';
import {
  aiProviderCompany,
  aiProviderProductName,
  offeredAiProviderIds,
  parseAiProviderId,
  type AiProviderId,
  type AiProvidersSession,
} from '../../../lib/aiProvider/aiProviders';
import { track } from '../../../lib/analytics/track';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import styles from './AiProviderPicker.module.css';

type SaveState = 'idle' | 'saving' | 'saved' | 'not_offered' | 'failed';

interface AiProviderPickerProps {
  aiProviders: AiProvidersSession | null | undefined;
}

function storedChoiceIsGone(
  stored: AiProviderId | null,
  offered: AiProviderId[]
): boolean {
  return stored != null && !offered.includes(stored);
}

export function aiProviderPickerShown(
  aiProviders: AiProvidersSession | null | undefined
): boolean {
  const offered = offeredAiProviderIds(aiProviders);
  const stored = parseAiProviderId(aiProviders?.chosen);
  return offered.length >= 2 || storedChoiceIsGone(stored, offered);
}

export function AiProviderPicker({
  aiProviders,
}: Readonly<AiProviderPickerProps>) {
  const { t } = useTranslation('account');
  const queryClient = useQueryClient();
  const offered = offeredAiProviderIds(aiProviders);
  const stored = parseAiProviderId(aiProviders?.chosen);
  const [picked, setPicked] = useState<AiProviderId | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const titleId = useId();
  const saving = saveState === 'saving';

  const storedGone = storedChoiceIsGone(stored, offered);
  const current = picked ?? (storedGone ? null : (stored ?? 'anthropic'));

  const choose = async (id: AiProviderId) => {
    if (id === current || saving) return;
    setSaveState('saving');
    const result = await get2ankiApi()
      .setAiProvider(id)
      .catch(() => 'failed' as const);
    setSaveState(result);
    if (result !== 'saved') return;
    setPicked(id);
    track('ai_provider_selected', { provider: id });
    queryClient.invalidateQueries({ queryKey: ['userLocals'] });
  };

  const statusText = () => {
    if (saveState === 'saved' && current != null) {
      return t('aiProvider.saved', { provider: aiProviderCompany(current) });
    }
    if (saveState === 'not_offered') return t('aiProvider.notOffered');
    if (saveState === 'failed') return t('aiProvider.saveFailed');
    if (current == null) return t('aiProvider.storedGone');
    return t('aiProvider.current', { provider: aiProviderCompany(current) });
  };

  return (
    <div className={pickerStyles.labeledRow}>
      <p id={titleId} className={pickerStyles.rowLabel}>
        {t('aiProvider.title')}
      </p>
      <p className={pickerStyles.rowDescription}>
        {t('aiProvider.description')}
      </p>
      <p className={styles.status} role="status">
        {statusText()}
      </p>
      <div
        className={styles.options}
        role="radiogroup"
        aria-labelledby={titleId}
      >
        {offered.map((id) => (
          <button
            key={id}
            type="button"
            className={styles.option}
            role="radio"
            aria-checked={id === current}
            aria-disabled={saving}
            onClick={() => choose(id)}
          >
            <span className={styles.optionName}>
              {aiProviderProductName(id)}
            </span>
            <span className={styles.optionDetail}>
              {t(`aiProvider.detail.${id}`)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

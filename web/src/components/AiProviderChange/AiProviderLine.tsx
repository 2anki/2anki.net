import { useTranslation } from 'react-i18next';
import {
  aiProviderCompany,
  storedAiProviderIsGone,
  type AiProvidersSession,
} from '../../lib/aiProvider/aiProviders';
import { AiProviderChange, canChangeAiProvider } from './AiProviderChange';
import styles from './AiProviderLine.module.css';

interface AiProviderLineProps {
  aiProviders: AiProvidersSession | null | undefined;
  aiOn: boolean;
  disabled?: boolean;
}

export function AiProviderLine({
  aiProviders,
  aiOn,
  disabled,
}: Readonly<AiProviderLineProps>) {
  const { t } = useTranslation(['account', 'aiPreview']);
  const provider = aiProviderCompany(aiProviders?.chosen);

  const sentence = () => {
    if (storedAiProviderIsGone(aiProviders)) {
      return t('account:aiProvider.storedGone');
    }
    return aiOn
      ? t('aiPreview:choiceConsent', { provider })
      : t('account:aiProvider.current', { provider });
  };

  return (
    <div className={styles.line}>
      {canChangeAiProvider(aiProviders) && <span>{sentence()}</span>}
      <AiProviderChange
        aiProviders={aiProviders}
        trigger="change"
        uploadAiOn={aiOn}
        disabled={disabled}
      />
    </div>
  );
}

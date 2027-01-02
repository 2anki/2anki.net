import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  aiProviderCompany,
  offeredAiProviderIds,
  storedAiProviderIsGone,
  type AiProvidersSession,
} from '../../lib/aiProvider/aiProviders';
import sharedStyles from '../../styles/shared.module.css';
import { AiProviderOptions } from '../AiProviderOptions/AiProviderOptions';
import styles from './AiProviderChange.module.css';

interface AiProviderChangeProps {
  aiProviders: AiProvidersSession | null | undefined;
  trigger: 'change' | 'company';
  uploadAiOn?: boolean;
  disabled?: boolean;
}

export function canChangeAiProvider(
  aiProviders: AiProvidersSession | null | undefined
): boolean {
  return offeredAiProviderIds(aiProviders).length >= 2;
}

export function AiProviderChange({
  aiProviders,
  trigger,
  uploadAiOn = false,
  disabled = false,
}: Readonly<AiProviderChangeProps>) {
  const { t } = useTranslation('account');
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const panelId = useId();

  const panelShown = open && !disabled;
  const outcomeShown =
    panelShown && offeredAiProviderIds(aiProviders).length > 0;
  if (!canChangeAiProvider(aiProviders) && !outcomeShown) return null;

  const storedGone = storedAiProviderIsGone(aiProviders);
  const company = storedGone
    ? t('aiProvider.title')
    : aiProviderCompany(aiProviders?.chosen);
  const triggerLabel = () => {
    if (storedGone) {
      return `${t('aiProvider.title')}. ${t('aiProvider.change')}`;
    }
    return trigger === 'change'
      ? t('aiProvider.changeLabel', { provider: company })
      : t('aiProvider.companyLabel', { provider: company });
  };

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !panelShown) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  return (
    <div className={styles.root} onKeyDown={closeOnEscape}>
      <button
        ref={triggerRef}
        type="button"
        className={trigger === 'change' ? styles.link : styles.pill}
        aria-label={triggerLabel()}
        aria-expanded={panelShown}
        aria-controls={panelShown ? panelId : undefined}
        disabled={disabled}
        onClick={() => setOpen((shown) => !shown)}
      >
        {trigger === 'change' ? t('aiProvider.change') : company}
      </button>
      {panelShown && (
        <div
          id={panelId}
          className={styles.panel}
          role="group"
          aria-labelledby={titleId}
          onClick={(event) => event.preventDefault()}
        >
          <AiProviderOptions
            aiProviders={aiProviders}
            titleId={titleId}
            uploadAiOn={uploadAiOn}
            onlyOneLeft={
              <p role="status" className={styles.onlyOneLeft}>
                {t('aiProvider.current', { provider: company })}
              </p>
            }
          />
          <button
            type="button"
            className={`${sharedStyles.aiInlineLink} ${styles.close}`}
            onClick={close}
          >
            {t('aiProvider.close')}
          </button>
        </div>
      )}
    </div>
  );
}

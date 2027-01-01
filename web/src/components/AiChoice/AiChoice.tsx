import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './AiChoice.module.css';

interface AiChoiceProps {
  aiOn: boolean;
  onChange: (next: boolean) => void;
  // The free AI credits gift's line, shown in place of the sample line while
  // the gift is open; null keeps the line's place empty until the gift status
  // loads. Leave it out where the gift is not offered.
  giftHelp?: string | null;
  providerName: string;
}

export function AiChoice({
  aiOn,
  onChange,
  giftHelp,
  providerName,
}: Readonly<AiChoiceProps>) {
  const { t } = useTranslation('aiPreview');
  const helpId = useId();
  const consentId = useId();
  const help = giftHelp === undefined ? t('choiceSampleHelp') : giftHelp;
  const describedBy = aiOn ? `${helpId} ${consentId}` : helpId;

  return (
    <div className={styles.choice}>
      <label className={styles.option}>
        <input
          type="checkbox"
          checked={aiOn}
          aria-describedby={describedBy}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{t('choiceLabel')}</span>
      </label>
      <p id={helpId} className={styles.help}>
        {help ?? ''}
      </p>
      <div aria-live="polite">
        {aiOn && (
          <p id={consentId} className={styles.consent}>
            {t('choiceConsent', { provider: providerName })}{' '}
            <a href="/documentation/reference/privacy">{t('choicePrivacy')}</a>
          </p>
        )}
      </div>
    </div>
  );
}

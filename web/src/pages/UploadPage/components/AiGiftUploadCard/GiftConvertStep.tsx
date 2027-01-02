import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { track } from '../../../../lib/analytics/track';
import { AiProviderLine } from '../../../../components/AiProviderChange/AiProviderLine';
import {
  currentAiProviderId,
  type AiProvidersSession,
} from '../../../../lib/aiProvider/aiProviders';
import { useAiProviderSaving } from '../../../../lib/aiProvider/aiProviderSave';
import { useAiSwitchMarker } from '../../../../lib/data_layer/aiConsent';
import { estimateGiftCredits } from '../../../../lib/aiGift/estimateGiftCredits';
import { uploadInputFormat } from './uploadInputFormat';
import { HeldFileRows } from './HeldFileRows';
import sharedStyles from '../../../../styles/shared.module.css';
import styles from './AiGiftUploadCard.module.css';

interface Props {
  files: readonly File[];
  creditsLeft: number;
  aiProviders?: AiProvidersSession | null;
  switchOnByDefault: boolean;
  onConvert: (claude: boolean, changed: boolean) => void;
  onRemove: () => void;
  estimate?: (files: readonly File[]) => Promise<number | null>;
}

interface Reading {
  estimate: number | null;
  defaultOn: boolean;
}

// The step between choosing a file and converting it, for an account whose
// next upload the server says can use gift credits: one switch, the cost
// before anything runs when there is an honest number, the line that Claude
// stops when the credits run out, and one primary action.
export function GiftConvertStep({
  files,
  creditsLeft,
  aiProviders,
  switchOnByDefault,
  onConvert,
  onRemove,
  estimate = estimateGiftCredits,
}: Readonly<Props>) {
  const { t } = useTranslation('aiGift');
  const [reading, setReading] = useState<Reading | null>(null);
  const [claude, setClaude] = useState(false);
  const savingProvider = useAiProviderSaving();
  const switchMarker = useAiSwitchMarker();
  const consentNow = `${currentAiProviderId(aiProviders)}:${switchMarker}`;
  const [consentFor, setConsentFor] = useState(consentNow);
  const [companySwitched, setCompanySwitched] = useState(false);
  if (consentFor !== consentNow) {
    setConsentFor(consentNow);
    setCompanySwitched(true);
    setClaude(false);
  }

  useEffect(() => {
    let live = true;
    void estimate(files).then((credits) => {
      if (!live) return;
      const fits = credits == null || credits <= creditsLeft;
      const defaultOn = switchOnByDefault && fits && !companySwitched;
      setReading({ estimate: credits, defaultOn });
      setClaude(defaultOn);
      track('ai_toggle_shown', {
        surface: 'upload_card',
        on: defaultOn,
        estimate: credits,
        fits,
        format: uploadInputFormat(files),
      });
    });
    return () => {
      live = false;
    };
  }, [files, creditsLeft, switchOnByDefault, companySwitched, estimate]);

  if (reading == null) {
    return (
      <div className={styles.step}>
        <HeldFileRows files={files} onRemove={onRemove} />
      </div>
    );
  }

  const costLine = (() => {
    if (reading.estimate == null) {
      return t('convert.left', { count: creditsLeft });
    }
    return reading.estimate <= creditsLeft
      ? t('convert.estimate', { count: reading.estimate, left: creditsLeft })
      : t('convert.over', { count: reading.estimate, left: creditsLeft });
  })();

  return (
    <div className={styles.step}>
      <HeldFileRows files={files} onRemove={onRemove} />
      <label className={styles.toggleRow}>
        <input
          type="checkbox"
          role="switch"
          className={styles.toggle}
          checked={claude}
          onChange={(event) => setClaude(event.target.checked)}
        />
        <span>{t('convert.toggle')}</span>
      </label>
      <AiProviderLine aiProviders={aiProviders} aiOn={claude} />
      <p className={styles.estimate}>
        {costLine} {t('convert.stops')}
      </p>
      <button
        type="button"
        className={`${sharedStyles.btnPrimary} ${styles.chooseButton}`}
        disabled={claude && savingProvider}
        onClick={() => {
          if (claude) {
            track('ai_toggle_on', {
              surface: 'upload_card',
              changed: claude !== reading.defaultOn,
            });
          }
          onConvert(claude, claude !== reading.defaultOn);
        }}
      >
        {t('convert.convert')}
      </button>
    </div>
  );
}

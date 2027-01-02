import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  aiProviderCompany,
  type AiProviderId,
} from '../../lib/aiProvider/aiProviders';
import { post } from '../../lib/backend/api';
import { useDialog } from '../../lib/hooks/useDialog';
import sharedStyles from '../../styles/shared.module.css';
import styles from './ConsentModal.module.css';

export type ConsentPurpose = 'chat' | 'photo' | 'noteType';

interface ConsentModalProps {
  onAccept: () => void;
  onDismiss: () => void;
  providerId: AiProviderId;
  purpose?: ConsentPurpose;
}

const CONSENT_COPY_KEYS: Record<
  ConsentPurpose,
  { title: string; body: string; start: string; signInTail: string }
> = {
  chat: {
    title: 'modals.consent.title',
    body: 'modals.consent.body',
    start: 'modals.consent.start',
    signInTail: 'modals.consent.toChat',
  },
  photo: {
    title: 'modals.consent.photoTitle',
    body: 'modals.consent.photoBody',
    start: 'modals.consent.agree',
    signInTail: 'modals.consent.toContinue',
  },
  noteType: {
    title: 'modals.consent.noteTypeTitle',
    body: 'modals.consent.noteTypeBody',
    start: 'modals.consent.agree',
    signInTail: 'modals.consent.toContinue',
  },
};

export default function ConsentModal({
  onAccept,
  onDismiss,
  providerId,
  purpose = 'chat',
}: Readonly<ConsentModalProps>) {
  const { t } = useTranslation();
  const copy = CONSENT_COPY_KEYS[purpose];
  const providerName = aiProviderCompany(providerId);
  const [pending, setPending] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const dialogRef = useDialog(true, onDismiss);

  const handleAccept = async () => {
    setPending(true);
    try {
      const res = await post('/api/chat/consent', { provider: providerId });
      if (res.ok) {
        onAccept();
      } else {
        setNeedsSignIn(true);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className={sharedStyles.dialog}
      aria-labelledby="consent-heading"
    >
      <div className={sharedStyles.modalCardNarrow}>
        <div className={sharedStyles.modalHeader}>
          <h2 id="consent-heading" className={sharedStyles.modalHeaderTitle}>
            {t(copy.title, { provider: providerName })}
          </h2>
        </div>
        <div className={sharedStyles.modalBody}>
          <p className={styles.body}>
            {t(copy.body, { provider: providerName })}
          </p>
          {needsSignIn && (
            <p className={styles.body}>
              <Link to="/login">{t('modals.consent.signIn')}</Link>
              {t(copy.signInTail)}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
              onClick={handleAccept}
              disabled={pending}
            >
              {t(copy.start)}
            </button>
            <button
              type="button"
              className={`${sharedStyles.btnSecondary} ${sharedStyles.btnInline}`}
              onClick={onDismiss}
              disabled={pending}
            >
              {t('modals.consent.notNow')}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

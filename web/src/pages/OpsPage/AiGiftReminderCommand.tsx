import { useState } from 'react';

import sharedStyles from '../../styles/shared.module.css';
import styles from './OpsPage.module.css';
import {
  sendAiGiftReminder,
  type AiGiftReminderPreview,
  type AiGiftReminderRefusal,
  type AiGiftReminderResponse,
} from './aiGiftReminder';

type Status = 'idle' | 'loading' | 'success' | 'error';

const REFUSAL_REASONS: ReadonlyMap<AiGiftReminderRefusal, string> = new Map([
  ['gift_ended', 'The gift has ended, so nothing can be sent.'],
  ['gift_off', 'The ai_credits_gift switch is off, so nothing can be sent.'],
]);

const accounts = (count: number) => `${count} account${count === 1 ? '' : 's'}`;

function refusalReason(result: AiGiftReminderResponse): string | null {
  return result.refused == null
    ? null
    : (REFUSAL_REASONS.get(result.refused) ?? 'The send was refused.');
}

function describePreview(result: AiGiftReminderResponse): string {
  const line = `${accounts(result.count)} would get the reminder. ${result.paying ?? 0} paying and ${result.suppressed} suppressed left out.`;
  const refusal = refusalReason(result);
  return refusal == null ? line : `${line} ${refusal}`;
}

function describeSend(result: AiGiftReminderResponse): string {
  const refusal = refusalReason(result);
  if (refusal != null) return refusal;
  if (result.alreadyRunning) {
    return 'Another run is sending. Nothing was sent from this one.';
  }
  const sent = `Reminder sent to ${accounts(result.count)}. ${result.failed} refused by the provider, ${result.unconfirmed ?? 0} unconfirmed and kept as sent, ${result.suppressed} suppressed.`;
  const notAttempted = result.notAttempted ?? 0;
  return notAttempted === 0
    ? sent
    : `${sent} Stopped after 3 failures in a row: ${accounts(notAttempted)} not attempted.`;
}

// Preview first: the send unlocks only after a preview in this session finds
// recipients and no refusal, and it asks before it goes out.
export default function AiGiftReminderCommand() {
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const [recipients, setRecipients] = useState<number | null>(null);
  const [preview, setPreview] = useState<AiGiftReminderPreview | null>(null);

  const runPreview = async () => {
    setStatus('loading');
    setMessage('');
    try {
      const result = await sendAiGiftReminder(true);
      setStatus('success');
      setMessage(describePreview(result));
      setPreview(result.preview ?? null);
      setRecipients(result.refused == null ? result.count : null);
    } catch (error) {
      setRecipients(null);
      setPreview(null);
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'Unknown error');
    }
  };

  const runSend = async () => {
    if (
      !globalThis.confirm(
        `Send the AI gift reminder to ${accounts(recipients ?? 0)}? Each account gets it once.`
      )
    ) {
      return;
    }
    setStatus('loading');
    setMessage('');
    try {
      const result = await sendAiGiftReminder(false);
      setStatus(result.refused == null ? 'success' : 'error');
      setMessage(describeSend(result));
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'Unknown error');
    }
    setRecipients(null);
  };

  return (
    <>
      <section className={`${sharedStyles.surface} ${styles.card}`}>
        <h3 className={styles.cardTitle}>AI gift reminder</h3>
        <p className={styles.panelSubtitle}>
          Emails each account with no plan whose free AI credits gift is still
          running and holds at least 50 credits, once. Paying, opted out,
          bounced and deleted accounts are left out. Preview first. The send
          unlocks after a preview finds recipients, and asks before anything
          goes out.
        </p>
        <div className={styles.controls}>
          <button
            type="button"
            className={sharedStyles.btnSmall}
            onClick={runPreview}
            disabled={status === 'loading'}
          >
            {status === 'loading' ? 'Working…' : 'Preview reminder'}
          </button>
          <button
            type="button"
            className={sharedStyles.btnSmall}
            onClick={runSend}
            disabled={
              status === 'loading' || recipients == null || recipients === 0
            }
          >
            Send reminder
          </button>
        </div>
        {preview != null && (
          <>
            <p className={styles.cardTitle}>{preview.subject}</p>
            <iframe
              title="AI gift reminder preview"
              className={styles.emailPreview}
              sandbox=""
              srcDoc={preview.html}
            />
          </>
        )}
      </section>

      {status === 'success' && message && (
        <div className={`${sharedStyles.alertSuccess} ${styles.banner}`}>
          {message}
        </div>
      )}
      {status === 'error' && message && (
        <div className={`${sharedStyles.alertDanger} ${styles.banner}`}>
          {message}
        </div>
      )}
    </>
  );
}

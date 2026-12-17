import { useState } from 'react';

import sharedStyles from '../../styles/shared.module.css';
import styles from './OpsPage.module.css';

type Status = 'idle' | 'loading' | 'success' | 'error';

interface ConfirmEmailFollowUpResponse {
  count: number;
  failed: number;
  suppressed: number;
  alreadyRunning: boolean;
  dryRun: boolean;
}

const accounts = (count: number) => `${count} account${count === 1 ? '' : 's'}`;

function describeResult(result: ConfirmEmailFollowUpResponse): string {
  if (result.dryRun) {
    return `${accounts(result.count)} would get the follow-up.`;
  }
  if (result.alreadyRunning) {
    return 'Another run is sending. Nothing was sent from this one.';
  }
  return `Follow-up sent to ${accounts(result.count)}. ${result.failed} failed, ${result.suppressed} suppressed.`;
}

async function callConfirmEmailFollowUps(
  dryRun: boolean
): Promise<ConfirmEmailFollowUpResponse> {
  const response = await fetch(
    `/api/ops/send-confirm-email-follow-ups?dryRun=${dryRun}`,
    { method: 'POST', credentials: 'include' }
  );
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(
      data.message ?? `${response.status} ${response.statusText}`
    );
  }
  return response.json();
}

export default function ConfirmEmailFollowUpCommand() {
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const [recipients, setRecipients] = useState<number | null>(null);

  const run = async (dryRun: boolean) => {
    if (
      !dryRun &&
      !globalThis.confirm(
        `Send the follow-up with a sign-in link to ${accounts(recipients ?? 0)}? Each account gets it once.`
      )
    ) {
      return;
    }
    setStatus('loading');
    setMessage('');
    try {
      const result = await callConfirmEmailFollowUps(dryRun);
      setStatus('success');
      setMessage(describeResult(result));
      setRecipients(result.dryRun ? result.count : null);
    } catch (error) {
      setRecipients(null);
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'Unknown error');
    }
  };

  return (
    <>
      <section className={`${sharedStyles.surface} ${styles.card}`}>
        <h3 className={styles.cardTitle}>Confirm email follow-up</h3>
        <p className={styles.panelSubtitle}>
          A second email for accounts that got the confirm email notice and are
          still locked out of their plan when this runs. Each gets a sign-in
          link that confirms the address, works once and lasts 7 days. Each
          account gets it once. Count first; the send unlocks after a count
          finds recipients, and asks before anything goes out.
        </p>
        <div className={styles.controls}>
          <button
            type="button"
            className={sharedStyles.btnSmall}
            onClick={() => run(true)}
            disabled={status === 'loading'}
          >
            {status === 'loading' ? 'Working…' : 'Count follow-up recipients'}
          </button>
          <button
            type="button"
            className={sharedStyles.btnSmall}
            onClick={() => run(false)}
            disabled={
              status === 'loading' || recipients == null || recipients === 0
            }
          >
            Send follow-up
          </button>
        </div>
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

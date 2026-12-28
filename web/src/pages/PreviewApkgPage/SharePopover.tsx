import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  createDeckShare,
  revokeDeckShare,
  getActiveSharesForUploadKey,
  ActiveShare,
} from '../../lib/backend/getSharedDeck';
import { track } from '../../lib/analytics/track';
import styles from './SharePopover.module.css';

interface SharePopoverProps {
  uploadKey: string;
}

type ShareStatus =
  | 'loading'
  | 'lookupFailed'
  | 'consent'
  | 'creating'
  | 'ready'
  | 'error';

type RemovalState = 'idle' | 'confirming' | 'removing' | 'failed';

interface FocusedButtonProps {
  className: string;
  onClick: () => void;
  label: string;
}

function FocusedButton({
  className,
  onClick,
  label,
}: Readonly<FocusedButtonProps>) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <button ref={ref} type="button" className={className} onClick={onClick}>
      {label}
    </button>
  );
}

interface RemovalControlsProps {
  removal: RemovalState;
  onStopRequest: () => void;
  onStopConfirm: () => void;
  onKeepSharing: () => void;
}

function RemovalControls({
  removal,
  onStopRequest,
  onStopConfirm,
  onKeepSharing,
}: Readonly<RemovalControlsProps>) {
  const { t } = useTranslation('previews');
  if (removal === 'idle') {
    return (
      <button type="button" className={styles.stopLink} onClick={onStopRequest}>
        {t('share.stopSharing')}
      </button>
    );
  }
  if (removal === 'failed') {
    return (
      <div className={styles.confirmDialog}>
        <p className={styles.errorText} role="alert">
          {t('share.stopFailed')}
        </p>
        <div className={styles.confirmButtons}>
          <FocusedButton
            className={styles.stopButton}
            onClick={onStopConfirm}
            label={t('share.tryAgain')}
          />
          <button
            type="button"
            className={styles.keepButton}
            onClick={onKeepSharing}
          >
            {t('share.keepSharing')}
          </button>
        </div>
      </div>
    );
  }
  const removing = removal === 'removing';
  return (
    <div className={styles.confirmDialog}>
      <p className={styles.confirmText}>{t('share.stopConfirm')}</p>
      <div className={styles.confirmButtons}>
        <button
          type="button"
          className={styles.stopButton}
          onClick={onStopConfirm}
          disabled={removing}
          aria-busy={removing}
        >
          {t('share.stopSharing')}
        </button>
        <button
          type="button"
          className={styles.keepButton}
          onClick={onKeepSharing}
          disabled={removing}
        >
          {t('share.keepSharing')}
        </button>
      </div>
    </div>
  );
}

interface PopoverBodyProps extends RemovalControlsProps {
  status: ShareStatus;
  share: ActiveShare | null;
  onRetryLookup: () => void;
  onCreate: () => void;
  onCopy: () => void;
}

function PopoverBody({
  status,
  share,
  removal,
  onRetryLookup,
  onCreate,
  onCopy,
  onStopRequest,
  onStopConfirm,
  onKeepSharing,
}: Readonly<PopoverBodyProps>) {
  const { t } = useTranslation('previews');
  if (status === 'loading') {
    return <p className={styles.loadingText}>{t('share.loading')}</p>;
  }
  if (status === 'lookupFailed') {
    return (
      <>
        <p className={styles.errorText} role="alert">
          {t('share.lookupFailed')}
        </p>
        <FocusedButton
          className={styles.createButton}
          onClick={onRetryLookup}
          label={t('share.tryAgain')}
        />
      </>
    );
  }
  if (status === 'creating') {
    return <p className={styles.loadingText}>{t('share.creatingLink')}</p>;
  }
  if (status === 'consent') {
    return (
      <>
        <p className={styles.helperText}>{t('share.helper')}</p>
        <button
          type="button"
          className={styles.createButton}
          onClick={onCreate}
        >
          {t('share.createLink')}
        </button>
      </>
    );
  }
  if (status === 'error') {
    return (
      <>
        <p className={styles.errorText}>{t('share.createFailed')}</p>
        <button
          type="button"
          className={styles.createButton}
          onClick={onCreate}
        >
          {t('share.tryAgain')}
        </button>
      </>
    );
  }
  if (share == null) {
    return <p className={styles.loadingText}>{t('share.loading')}</p>;
  }
  return (
    <>
      <div className={styles.urlRow}>
        <input
          type="text"
          readOnly
          value={share.url}
          className={styles.urlInput}
          aria-label={t('share.shareLink')}
          onFocus={(e) => e.target.select()}
        />
        <button type="button" className={styles.copyButton} onClick={onCopy}>
          {t('share.copyLink')}
        </button>
      </div>
      <p className={styles.helperText}>{t('share.helper')}</p>
      <RemovalControls
        removal={removal}
        onStopRequest={onStopRequest}
        onStopConfirm={onStopConfirm}
        onKeepSharing={onKeepSharing}
      />
    </>
  );
}

export function SharePopover({ uploadKey }: Readonly<SharePopoverProps>) {
  const { t } = useTranslation('previews');
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState<ActiveShare | null>(null);
  const [status, setStatus] = useState<ShareStatus>('loading');
  const [removal, setRemoval] = useState<RemovalState>('idle');
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [showToast, setShowToast] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const removalInFlight = useRef(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStatus('loading');
    getActiveSharesForUploadKey(uploadKey)
      .then((existing) => {
        if (cancelled) return;
        if (existing == null) {
          setStatus('consent');
        } else {
          setShare(existing);
          setStatus('ready');
        }
      })
      .catch(() => {
        if (!cancelled) setStatus('lookupFailed');
      });
    return () => {
      cancelled = true;
    };
  }, [open, uploadKey, lookupAttempt]);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (
        !removalInFlight.current &&
        anchorRef.current &&
        e.target instanceof Node &&
        !anchorRef.current.contains(e.target)
      ) {
        setOpen(false);
        setRemoval('idle');
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  const createLink = async () => {
    setStatus('creating');
    try {
      const result = await createDeckShare(uploadKey);
      track('share_link_created');
      setShare({
        token: result.token,
        upload_key: uploadKey,
        url: result.url,
        created_at: new Date().toISOString(),
        view_count: 0,
      });
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  };

  const copyLink = async () => {
    if (share == null) return;
    try {
      await navigator.clipboard.writeText(share.url);
      setShowToast(true);
      setTimeout(() => setShowToast(false), 2000);
    } catch {
      // Clipboard API unavailable — the URL is selectable in the input.
    }
  };

  const stopSharing = async () => {
    if (share == null || removalInFlight.current) return;
    removalInFlight.current = true;
    setRemoval('removing');
    try {
      await revokeDeckShare(share.token);
      setShare(null);
      setRemoval('idle');
      setOpen(false);
    } catch {
      setRemoval('failed');
    } finally {
      removalInFlight.current = false;
    }
  };

  return (
    <>
      <div className={styles.anchor} ref={anchorRef}>
        <button
          type="button"
          className={styles.trigger}
          onClick={() => {
            if (removalInFlight.current) return;
            setOpen((prev) => !prev);
            setRemoval('idle');
          }}
          aria-expanded={open}
          aria-haspopup="dialog"
        >
          {t('share.share')}
        </button>

        {open && (
          <dialog
            open
            className={styles.popover}
            aria-label={t('share.shareThisDeck')}
          >
            <p className={styles.popoverTitle}>{t('share.shareThisDeck')}</p>
            <PopoverBody
              status={status}
              share={share}
              removal={removal}
              onRetryLookup={() => setLookupAttempt((n) => n + 1)}
              onCreate={createLink}
              onCopy={copyLink}
              onStopRequest={() => setRemoval('confirming')}
              onStopConfirm={stopSharing}
              onKeepSharing={() => setRemoval('idle')}
            />
          </dialog>
        )}
      </div>

      {showToast && (
        <div className={styles.toast} role="status" aria-live="polite">
          {t('share.linkCopied')}
        </div>
      )}
    </>
  );
}

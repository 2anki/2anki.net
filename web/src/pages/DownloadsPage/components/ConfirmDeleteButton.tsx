import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import TrashIcon from '../../../components/icons/TrashIcon';
import styles from '../DownloadsPage.module.css';

interface ConfirmDeleteButtonProps {
  label: string;
  title: string;
  describedBy: string;
  onConfirm: () => Promise<void>;
}

type Phase = 'idle' | 'confirming' | 'deleting';

export function ConfirmDeleteButton({
  label,
  title,
  describedBy,
  onConfirm,
}: Readonly<ConfirmDeleteButtonProps>) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>('idle');
  const returnFocusToTrigger = useRef(false);
  const groupRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (phase === 'confirming') {
      confirmRef.current?.focus();
    } else if (phase === 'idle' && returnFocusToTrigger.current) {
      returnFocusToTrigger.current = false;
      triggerRef.current?.focus();
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== 'confirming') return;
    const closeOnPointerAway = (event: PointerEvent) => {
      if (groupRef.current?.contains(event.target as Node)) return;
      setPhase('idle');
    };
    document.addEventListener('pointerdown', closeOnPointerAway);
    return () =>
      document.removeEventListener('pointerdown', closeOnPointerAway);
  }, [phase]);

  const cancel = () => {
    returnFocusToTrigger.current = true;
    setPhase('idle');
  };

  const cancelOnEscape = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    cancel();
  };

  const confirm = async () => {
    setPhase('deleting');
    await onConfirm();
    setPhase('idle');
  };

  if (phase === 'idle') {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setPhase('confirming')}
        className={`${styles.iconButton} ${styles.iconButtonDanger}`}
        aria-label={label}
        aria-describedby={describedBy}
        title={title}
      >
        <TrashIcon width={16} height={16} />
      </button>
    );
  }

  return (
    <span ref={groupRef} className={styles.confirmGroup}>
      <button
        ref={confirmRef}
        type="button"
        className={styles.confirmDelete}
        aria-describedby={describedBy}
        disabled={phase === 'deleting'}
        onClick={() => void confirm()}
        onKeyDown={cancelOnEscape}
      >
        {t('downloads.actions.confirmDelete')}
      </button>
      <button
        type="button"
        className={styles.confirmCancel}
        onClick={cancel}
        onKeyDown={cancelOnEscape}
      >
        {t('downloads.actions.cancelDelete')}
      </button>
    </span>
  );
}

import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useDialog } from '../../../lib/hooks/useDialog';
import sharedStyles from '../../../styles/shared.module.css';
import styles from '../AccountPage.module.css';

export function AccountDeletion() {
  const { t } = useTranslation('account');
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = useState(false);
  const title = useId();
  const description = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const close = () => setIsOpen(false);
  const dialogRef = useDialog(isOpen, close);

  useEffect(() => {
    if (isOpen) {
      opened.current = true;
      cancelRef.current?.focus();
    } else if (opened.current) {
      opened.current = false;
      triggerRef.current?.focus();
    }
  }, [isOpen]);

  return (
    <div className={styles.securityRow}>
      <div>
        <h3 className={styles.rowTitle}>
          {t('accountDeletion.deleteAccount')}
        </h3>
        <p className={styles.rowDescription}>{t('accountDeletion.warning')}</p>
      </div>
      <button
        ref={triggerRef}
        type="button"
        className={styles.dangerButton}
        aria-haspopup="dialog"
        onClick={() => setIsOpen(true)}
      >
        {t('accountDeletion.deleteAccount')}
      </button>
      <dialog
        ref={dialogRef}
        className={sharedStyles.dialog}
        aria-labelledby={title}
        aria-describedby={description}
      >
        <div className={sharedStyles.modalCardNarrow}>
          <div className={sharedStyles.modalHeader}>
            <h2 id={title} className={styles.deleteTitle}>
              {t('accountDeletion.deleteAccountQuestion')}
            </h2>
            <button
              type="button"
              aria-label={t('accountDeletion.close')}
              onClick={close}
              className={styles.closeButton}
            >
              &times;
            </button>
          </div>
          <section id={description} className={sharedStyles.modalBody}>
            {t('accountDeletion.warning')}
          </section>
          <div className={styles.deleteFooter}>
            <button
              ref={cancelRef}
              type="button"
              className={sharedStyles.btnSecondary}
              onClick={close}
            >
              {t('accountDeletion.cancel')}
            </button>
            <button
              type="button"
              className={styles.dangerButton}
              onClick={() => navigate('/delete-account')}
            >
              {t('accountDeletion.deleteAccount')}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

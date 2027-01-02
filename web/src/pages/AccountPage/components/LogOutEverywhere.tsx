import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import { ErrorPresenter } from '../../../components/errors/ErrorPresenter';
import styles from '../AccountPage.module.css';

export function LogOutEverywhere() {
  const { t } = useTranslation('account');
  const [isConfirming, setIsConfirming] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const notice = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (failure != null && !isWorking) {
      confirmButton.current?.focus();
    }
  }, [failure, isWorking]);

  useEffect(() => {
    if (isConfirming) {
      cancelButton.current?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [isConfirming]);

  const revokeAll = async () => {
    setIsWorking(true);
    setFailure(null);
    try {
      await get2ankiApi().logoutEverywhere();
    } catch (error) {
      setFailure(error);
      setIsWorking(false);
    }
  };

  return (
    <div className={styles.securityRow}>
      <div>
        <h3 className={styles.rowTitle}>{t('logOutEverywhere.sessions')}</h3>
        <p id={notice} className={styles.rowDescription}>
          {t('logOutEverywhere.notice')}
        </p>
        {failure != null && <ErrorPresenter error={failure} />}
      </div>
      {isConfirming ? (
        <div className={styles.buttonRow}>
          <button
            ref={confirmButton}
            aria-describedby={notice}
            type="button"
            className={styles.neutralButton}
            onClick={revokeAll}
            disabled={isWorking}
          >
            {t('logOutEverywhere.confirm')}
          </button>
          <button
            type="button"
            className={styles.ghostButton}
            ref={cancelButton}
            onClick={() => {
              setFailure(null);
              restoreFocus.current = true;
              setIsConfirming(false);
            }}
            disabled={isWorking}
          >
            {t('logOutEverywhere.cancel')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={styles.neutralButton}
          ref={trigger}
          aria-describedby={notice}
          onClick={() => setIsConfirming(true)}
        >
          {t('logOutEverywhere.logOutEverywhere')}
        </button>
      )}
    </div>
  );
}

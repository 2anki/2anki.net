import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import { ErrorPresenter } from '../../../components/errors/ErrorPresenter';
import styles from '../AccountPage.module.css';

export function LogOutEverywhere() {
  const { t } = useTranslation('account');
  const [isConfirming, setIsConfirming] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (failure != null && !isWorking) {
      confirmButton.current?.focus();
    }
  }, [failure, isWorking]);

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
    <section className={styles.section}>
      <h4 className={styles.sessionsTitle}>{t('logOutEverywhere.sessions')}</h4>
      <div className={styles.sessionsNotice}>
        {t('logOutEverywhere.notice')}
      </div>
      {failure != null && <ErrorPresenter error={failure} />}
      {isConfirming ? (
        <div className={styles.buttonRow}>
          <button
            ref={confirmButton}
            type="button"
            className={styles.sessionsButton}
            onClick={revokeAll}
            disabled={isWorking}
          >
            {t('logOutEverywhere.confirm')}
          </button>
          <button
            type="button"
            className={styles.sessionsButtonGhost}
            onClick={() => setIsConfirming(false)}
            disabled={isWorking}
          >
            {t('logOutEverywhere.cancel')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={styles.sessionsButton}
          onClick={() => setIsConfirming(true)}
        >
          {t('logOutEverywhere.logOutEverywhere')}
        </button>
      )}
    </section>
  );
}

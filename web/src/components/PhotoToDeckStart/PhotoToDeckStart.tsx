import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { track } from '../../lib/analytics/track';
import sharedStyles from '../../styles/shared.module.css';
import { SessionCta } from '../SessionCta/SessionCta';
import styles from './PhotoToDeckStart.module.css';

const PHOTO_TO_DECK_PATH = '/photo-to-deck';

function signUpThenPhotoToDeck(source: string): string {
  const params = new URLSearchParams({
    source,
    redirect: PHOTO_TO_DECK_PATH,
  });
  return `/register?${params.toString()}`;
}

interface Props {
  source: string;
}

export function PhotoToDeckStart({ source }: Readonly<Props>) {
  const { t } = useTranslation('common');

  const startLink = (to: string, label: string, signedIn: boolean | null) => (
    <Link
      to={to}
      className={`${sharedStyles.btnPrimary} ${styles.button}`}
      onClick={() =>
        track('photo_landing_start_clicked', {
          path: source,
          signed_in: signedIn,
        })
      }
    >
      {label}
    </Link>
  );

  return (
    <div className={styles.start}>
      <SessionCta
        signedIn={startLink(
          PHOTO_TO_DECK_PATH,
          t('upload.form.tryPhotoToDeck'),
          true
        )}
        signedOut={
          <>
            {startLink(
              signUpThenPhotoToDeck(source),
              t('upload.form.imagesCreateAccount'),
              false
            )}
            <p className={styles.note}>{t('upload.form.imagesBodyAccount')}</p>
          </>
        }
        pending={startLink(
          PHOTO_TO_DECK_PATH,
          t('upload.form.tryPhotoToDeck'),
          null
        )}
        signedOutReserveClassName={styles.noteReserve}
      />
    </div>
  );
}

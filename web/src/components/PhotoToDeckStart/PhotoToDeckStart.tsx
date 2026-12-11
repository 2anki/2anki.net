import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { track } from '../../lib/analytics/track';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { hasSessionHint } from '../../lib/sessionHint';
import sharedStyles from '../../styles/shared.module.css';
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
  const { data } = useUserLocals();
  const sessionUser = data?.user;
  const loadedSignedIn = sessionUser == null ? null : sessionUser.id != null;
  const signedIn = loadedSignedIn ?? hasSessionHint();

  const onStart = () => {
    track('photo_landing_start_clicked', {
      path: source,
      signed_in: loadedSignedIn,
    });
  };

  return (
    <div className={styles.start}>
      <Link
        to={signedIn ? PHOTO_TO_DECK_PATH : signUpThenPhotoToDeck(source)}
        className={`${sharedStyles.btnPrimary} ${styles.button}`}
        onClick={onStart}
      >
        {signedIn
          ? t('upload.form.tryPhotoToDeck')
          : t('upload.form.imagesCreateAccount')}
      </Link>
      {!signedIn && (
        <p className={styles.note}>{t('upload.form.imagesBodyAccount')}</p>
      )}
    </div>
  );
}

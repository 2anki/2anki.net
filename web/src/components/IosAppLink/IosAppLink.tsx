import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { track } from '../../lib/analytics/track';
import { isIosDevice } from '../../lib/device/isIosDevice';
import styles from './IosAppLink.module.css';

export type IosAppLinkPlacement =
  | 'home_study_step'
  | 'home_elsewhere'
  | 'upload_study_step'
  | 'upload_too_large'
  | 'downloads_too_large';

interface IosAppLinkProps {
  placement: IosAppLinkPlacement;
  copy: 'study' | 'tooLarge';
}

const TOO_LARGE_CODES = new Set(['too_large', 'zip_too_large']);

export function isTooLargeUploadCode(code: string | undefined): boolean {
  return code != null && TOO_LARGE_CODES.has(code);
}

export function IosAppLink({ placement, copy }: Readonly<IosAppLinkProps>) {
  const { t } = useTranslation('iosApp');
  if (!isIosDevice()) return null;
  return (
    <p className={styles.line}>
      <Link
        to="/app/"
        className={styles.link}
        onClick={() => track('home_native_app_link_clicked', { placement })}
      >
        {t(copy)}
      </Link>
    </p>
  );
}

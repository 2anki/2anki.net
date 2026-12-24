import { useTranslation } from 'react-i18next';
import styles from './GoogleUnavailableNotice.module.css';

export function GoogleUnavailableNotice() {
  const { t } = useTranslation('googleUnavailable');
  return <p className={styles.notice}>{t('drive')}</p>;
}

import { useTranslation } from 'react-i18next';
import styles from './GoogleUnavailableNotice.module.css';

type Props =
  | { readonly kind: 'signIn' | 'signUp'; readonly emailLinkLabel: string }
  | { readonly kind: 'drive' };

export function GoogleUnavailableNotice(props: Props) {
  const { t } = useTranslation('googleUnavailable');
  const message =
    props.kind === 'drive'
      ? t('drive')
      : t(props.kind, { button: props.emailLinkLabel });
  return <p className={styles.notice}>{message}</p>;
}

import { useTranslation } from 'react-i18next';
import styles from '../AccountPage.module.css';
import { ChangeEmail } from './ChangeEmail';

interface User {
  name: string;
  email: string;
}

interface UserProfileProps {
  readonly user: User;
}

export function UserProfile({ user }: UserProfileProps) {
  const { t } = useTranslation('accountx');
  const isPrivateRelay = user.email.endsWith('@privaterelay.appleid.com');

  const name = user.name?.trim();

  return (
    <div className={styles.profile}>
      <div className={styles.identity}>
        <span className={styles.avatar} aria-hidden="true" data-hj-suppress>
          {Array.from(user.email.trim())[0]?.toUpperCase()}
        </span>
        <div className={styles.profileText}>
          {name && name !== user.email && (
            <p className={styles.name} data-hj-suppress>
              <bdi>{name}</bdi>
            </p>
          )}
          <p
            className={name && name !== user.email ? styles.email : styles.name}
            data-hj-suppress
          >
            <bdi>{user.email}</bdi>
          </p>
          {isPrivateRelay && (
            <p className={styles.privacyNote}>{t('profile.hideMyEmailNote')}</p>
          )}
        </div>
      </div>
      <ChangeEmail />
    </div>
  );
}

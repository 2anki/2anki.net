import { useSyncExternalStore } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import {
  lastDeckGoneAtSignIn,
  subscribeLastDeckGoneAtSignIn,
} from '../../../../lib/upload/lastDeck';
import formStyles from './UploadForm.module.css';

function displayName(deckName: string): string {
  return deckName.replace(/\.apkg$/i, '');
}

export function LastDeckGoneNotice() {
  const { t } = useTranslation('lastDeck');
  const goneDeckName = useSyncExternalStore(
    subscribeLastDeckGoneAtSignIn,
    lastDeckGoneAtSignIn,
    lastDeckGoneAtSignIn
  );

  if (goneDeckName == null) return null;

  return (
    <div className={formStyles.lastDeck}>
      <p className={formStyles.resumeText} role="status">
        <Trans
          t={t}
          i18nKey="goneAfterSignIn"
          values={{ name: displayName(goneDeckName) }}
          components={{
            name: <span className={formStyles.lastDeckName} data-hj-suppress />,
          }}
        />
      </p>
    </div>
  );
}

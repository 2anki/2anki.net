import { Trans, useTranslation } from 'react-i18next';
import type { MissingSelectionDeck } from '../../../../lib/backend/buildDeckSelection';
import styles from './DeckSelection.module.css';

export function MissingDeckLines({
  missing,
}: Readonly<{ missing: MissingSelectionDeck[] }>) {
  const { t } = useTranslation('bulkdownload');
  if (missing.length === 0) return null;
  return (
    <ul className={styles.missingList}>
      {missing.map((deck) => (
        <li key={deck.key}>
          <Trans
            t={t}
            i18nKey={
              deck.reason === 'missing' ? 'noLongerStored' : 'couldNotCombine'
            }
            values={{ name: deck.name }}
            components={{
              name: <span className={styles.deckName} data-hj-suppress />,
            }}
          />
        </li>
      ))}
    </ul>
  );
}

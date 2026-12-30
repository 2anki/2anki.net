import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SelectableDeck } from '../../helpers/selectableDeck';
import styles from './DeckSelection.module.css';

export function SelectDeckCell({
  deck,
  nameId,
  checked,
  disabled,
  onToggle,
}: Readonly<{
  deck: SelectableDeck | null;
  nameId: string;
  checked: boolean;
  disabled: boolean;
  onToggle: (key: string) => void;
}>) {
  const { t } = useTranslation('bulkdownload');
  if (deck == null) return <td role="cell" className={styles.selectCell} />;
  return (
    <td role="cell" className={styles.selectCell}>
      <input
        type="checkbox"
        className={styles.checkbox}
        checked={checked}
        disabled={disabled && !checked}
        onChange={() => onToggle(deck.key)}
        aria-label={t('selectDeck')}
        aria-describedby={nameId}
      />
    </td>
  );
}

export function SelectAllHeader({
  state,
  disabled,
  onToggle,
}: Readonly<{
  state: 'none' | 'some' | 'all';
  disabled: boolean;
  onToggle: () => void;
}>) {
  const { t } = useTranslation('bulkdownload');
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some';
  }, [state]);

  return (
    <th scope="col" role="columnheader" className={styles.selectCell}>
      <input
        ref={ref}
        type="checkbox"
        className={`${styles.checkbox} ${styles.selectAllCheckbox}`}
        checked={state === 'all'}
        disabled={disabled}
        onChange={onToggle}
        aria-label={t('selectAll')}
      />
    </th>
  );
}

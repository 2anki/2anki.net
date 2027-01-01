import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import CloseIcon from '../../../components/icons/CloseIcon';
import sharedStyles from '../../../styles/shared.module.css';
import searchStyles from '../SearchPage.module.css';
import { isImeComposing } from '../../../lib/keyboard/isImeComposing';

interface SearchBarProps {
  value: string;
  onSearchQueryChanged: (query: string) => void;
  onSearchClicked: () => void;
  inProgress: boolean;
}

function SearchBar({
  value,
  onSearchQueryChanged,
  onSearchClicked,
  inProgress,
}: Readonly<SearchBarProps>) {
  const { t } = useTranslation('search');
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const clear = () => {
    onSearchQueryChanged('');
    input.current?.focus();
  };
  return (
    <div className={searchStyles.searchField}>
      <label className={sharedStyles.srOnly} htmlFor={inputId}>
        {t('searchBar.label')}
      </label>
      <input
        id={inputId}
        ref={input}
        enterKeyHint="search"
        data-hj-suppress
        value={value}
        type="text"
        className={searchStyles.searchInput}
        placeholder={t('searchBar.placeholder')}
        aria-busy={inProgress}
        data-searching={inProgress ? 'true' : 'false'}
        onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
          if (isImeComposing(e)) return;
          if (e.key === 'Enter') onSearchClicked();
          if (e.key === 'Escape' && value) clear();
        }}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
          onSearchQueryChanged(event.target.value);
        }}
      />
      {value && (
        <button
          type="button"
          className={searchStyles.clearSearch}
          aria-label={t('ankify:subscriptions.clearSearch')}
          onClick={clear}
        >
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

export default SearchBar;

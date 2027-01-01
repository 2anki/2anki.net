import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import CheckIcon from '../../../components/icons/CheckIcon';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import NotionObject from '../../../lib/interfaces/NotionObject';
import { BlockIcon } from '../../SearchPage/components/BlockIcon';
import styles from '../ImportPage.module.css';
import sharedStyles from '../../../styles/shared.module.css';

interface NotionPagePickerProps {
  selectedPageId: string | null;
  onPageSelected: (page: Pick<NotionObject, 'id' | 'title'> | null) => void;
  disabled: boolean;
}

export default function NotionPagePicker({
  selectedPageId,
  onPageSelected,
  disabled,
}: Readonly<NotionPagePickerProps>) {
  const { t } = useTranslation('tools');
  const [query, setQuery] = useState('');
  const [pages, setPages] = useState<NotionObject[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>(
    'loading'
  );

  const search = useCallback(async (searchQuery: string) => {
    setStatus('loading');
    try {
      setPages(await get2ankiApi().searchTopLevelPages(searchQuery));
      setStatus('ready');
    } catch {
      setStatus('failed');
    }
  }, []);

  useEffect(() => {
    search('');
  }, [search]);

  return (
    <div className={styles.pagePicker}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (status === 'loading' || disabled) return;
          onPageSelected(null);
          search(query.trim());
        }}
        className={styles.pagePickerSearch}
      >
        <input
          type="search"
          data-hj-suppress
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            onPageSelected(null);
          }}
          placeholder={t('import.searchPlaceholder')}
          aria-label={t('ankify:pagePicker.searchLabel')}
          disabled={disabled}
          className={styles.pagePickerInput}
        />
        <button
          type="submit"
          disabled={disabled || status === 'loading'}
          className={sharedStyles.btnSecondary}
        >
          {t('import.searchButton')}
        </button>
      </form>
      {status === 'loading' && (
        <p role="status" className={sharedStyles.subtitle}>
          {t('ankify:pagePicker.looking')}
        </p>
      )}
      {status === 'failed' && (
        <p role="alert" className={styles.dropZoneError}>
          {t('ankify:pagePicker.loadError')}
        </p>
      )}
      {status === 'ready' && pages.length === 0 && (
        <p role="status" className={sharedStyles.subtitle}>
          {t('import.noPagesFound')}
        </p>
      )}
      {status === 'ready' && pages.length > 0 && (
        <div className={styles.pagePickerList} data-hj-suppress>
          {pages.map((page) => {
            const title =
              page.title?.trim() || t('ankify:subscriptions.untitledPage');
            const selected = selectedPageId === page.id;
            return (
              <button
                key={page.id}
                type="button"
                className={styles.pagePickerRow}
                aria-pressed={selected}
                onClick={() => onPageSelected({ id: page.id, title })}
                disabled={disabled}
              >
                {page.icon && (
                  <span aria-hidden="true">
                    <BlockIcon icon={page.icon} />
                  </span>
                )}
                <span className={styles.pagePickerTitle}>{title}</span>
                {selected && <CheckIcon />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

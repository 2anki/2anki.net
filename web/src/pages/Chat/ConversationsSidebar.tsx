import { track } from '../../lib/analytics/track';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import CloseIcon from '../../components/icons/CloseIcon';
import DotsHorizontal from '../../components/icons/DotsHorizontal';
import TrashIcon from '../../components/icons/TrashIcon';
import PencilIcon from '../../components/icons/PencilIcon';
import { useDialog } from '../../lib/hooks/useDialog';
import { useDialogFocus } from '../../lib/hooks/useDialogFocus';
import sharedStyles from '../../styles/shared.module.css';
import styles from './ConversationsSidebar.module.css';
import { isImeComposing } from '../../lib/keyboard/isImeComposing';

export interface ConversationSummary {
  id: number;
  title: string;
  updatedAt: string;
}

interface Props {
  conversations: ConversationSummary[];
  activeId: number | null;
  pendingId?: number | null;
  historyStatus?: 'loading' | 'ready' | 'error';
  onRetry?: () => void;
  onSelect: (id: number) => void;
  onNew: () => void;
  onRename: (id: number, title: string) => void;
  onDelete: (id: number) => void;
  onDeleteAll: () => void;
  isOpen: boolean;
  onClose: () => void;
}

function conversationTitleId(conversationId: number): string {
  return `chat-conversation-title-${conversationId}`;
}

function createTimeFormatter(language: string) {
  const relative = new Intl.RelativeTimeFormat(language, { style: 'short' });
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  const time = new Intl.DateTimeFormat(language, { timeStyle: 'short' });
  return (iso: string) => {
    const then = Date.parse(iso);
    if (Number.isNaN(then)) return '';
    const minutes = Math.floor((Date.now() - then) / 60_000);
    if (minutes < 1) return time.format(then);
    if (minutes < 60) return relative.format(-minutes, 'minute');
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return relative.format(-hours, 'hour');
    const days = Math.floor(hours / 24);
    if (days < 7) return relative.format(-days, 'day');
    return date.format(then);
  };
}

export default function ConversationsSidebar({
  conversations,
  activeId,
  pendingId,
  historyStatus = 'ready',
  onRetry,
  onSelect,
  onNew,
  onRename,
  onDelete,
  onDeleteAll,
  isOpen,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation(['chat', 'errors']);
  const formatTime = useMemo(
    () => createTimeFormatter(i18n.language),
    [i18n.language]
  );
  const [query, setQuery] = useState('');
  const filter = query.trim().toLocaleLowerCase(i18n.language);
  const filtered = filter
    ? conversations.filter((c) =>
        c.title.toLocaleLowerCase(i18n.language).includes(filter)
      )
    : conversations;
  const [menuOpenFor, setMenuOpenFor] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteAllOpen, setConfirmDeleteAllOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuAbove, setMenuAbove] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const returnFocusId = useRef<number | null>(null);
  const asideRef = useRef<HTMLElement>(null);
  const deleteAllTriggerRef = useRef<HTMLButtonElement>(null);
  const deleteAllCancelRef = useRef<HTMLButtonElement>(null);

  const closeConfirmDeleteAll = () => setConfirmDeleteAllOpen(false);
  const deleteAllDialogRef = useDialog(
    confirmDeleteAllOpen,
    closeConfirmDeleteAll
  );

  useDialogFocus(asideRef, onClose, isOpen && !confirmDeleteAllOpen);

  const confirmWasOpen = useRef(false);
  useEffect(() => {
    if (confirmDeleteAllOpen) {
      confirmWasOpen.current = true;
      deleteAllCancelRef.current?.focus();
    } else if (confirmWasOpen.current) {
      confirmWasOpen.current = false;
      deleteAllTriggerRef.current?.focus();
    }
  }, [confirmDeleteAllOpen]);

  useLayoutEffect(() => {
    const wrapper = menuRef.current;
    const list = listRef.current;
    if (menuOpenFor == null || wrapper == null || list == null) return;
    const row = wrapper.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    const menu = wrapper.querySelector<HTMLElement>('[role="menu"]');
    const height = (menu?.offsetHeight ?? 0) + 2;
    setMenuAbove(
      bounds.bottom - row.bottom < height && row.top - bounds.top >= height
    );
    menu?.querySelector('button')?.focus({ preventScroll: true });
  }, [menuOpenFor]);

  useEffect(() => {
    if (menuOpenFor == null) return;
    function handleClickOutside(e: MouseEvent) {
      if (
        menuRef.current != null &&
        !menuRef.current.contains(e.target as Node)
      ) {
        setMenuOpenFor(null);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [menuOpenFor]);

  useEffect(() => {
    if (renamingId != null) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    } else if (returnFocusId.current != null) {
      const title = document.getElementById(
        conversationTitleId(returnFocusId.current)
      );
      const target =
        title?.closest('button') ?? asideRef.current?.querySelector('input');
      target?.focus();
      returnFocusId.current = null;
    }
  }, [renamingId]);

  function startRename(id: number, currentTitle: string) {
    setRenamingId(id);
    setRenameDraft(currentTitle);
    setMenuOpenFor(null);
  }

  function commitRename(id: number) {
    const next = renameDraft.trim();
    if (next.length > 0) {
      onRename(id, next);
    }
    setRenamingId(null);
    setRenameDraft('');
  }

  function resetSearch() {
    setQuery('');
    setMenuOpenFor(null);
  }

  function cancelRename() {
    setRenamingId(null);
    setRenameDraft('');
  }

  return (
    <>
      {isOpen && (
        <button
          type="button"
          className={styles.scrim}
          tabIndex={-1}
          aria-label={t('sidebar.closeConversations')}
          onClick={() => {
            resetSearch();
            onClose();
          }}
        />
      )}
      <aside
        ref={asideRef}
        id="conversations-sidebar"
        role={isOpen ? 'dialog' : undefined}
        aria-modal={isOpen || undefined}
        data-hj-suppress
        className={`${styles.sidebar} ${isOpen ? styles.sidebarOpen : ''}`}
        aria-label={t('sidebar.conversations')}
      >
        <div className={styles.toolbar}>
          <button
            type="button"
            className={styles.newChatBtn}
            onClick={() => {
              resetSearch();
              onNew();
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M8 2v12M2 8h12" />
            </svg>
            {t('sidebar.newChat')}
          </button>
          {isOpen && (
            <button
              type="button"
              className={styles.close}
              aria-label={t('deleteAll.close')}
              onClick={() => {
                resetSearch();
                onClose();
              }}
            >
              <CloseIcon width={20} height={20} />
            </button>
          )}
        </div>
        {(conversations.length > 0 || query !== '') && (
          <label className={styles.search}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="8.5" cy="8.5" r="6" />
              <path d="m13 13 4.5 4.5" />
            </svg>
            <input
              type="search"
              aria-label={t('sidebar.search')}
              placeholder={t('sidebar.search')}
              value={query}
              autoComplete="off"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query.length > 0) {
                  e.stopPropagation();
                  if (!isImeComposing(e)) resetSearch();
                }
              }}
            />
          </label>
        )}
        <h2 className={styles.listHeading}>{t('page.pastChats')}</h2>
        {historyStatus === 'loading' && (
          <p role="status" className={styles.empty}>
            {t('errors:skeleton.loading')}
          </p>
        )}
        {historyStatus === 'error' && (
          <div role="alert" className={styles.empty}>
            {t('sidebar.loadError')}
            <button type="button" className={styles.retry} onClick={onRetry}>
              {t('composer.retry')}
            </button>
          </div>
        )}
        {historyStatus === 'ready' && filtered.length === 0 && (
          <p role="status" className={styles.empty}>
            {filter ? t('sidebar.noResults') : t('sidebar.empty')}
          </p>
        )}
        {filtered.length > 0 && (
          <ul className={styles.list} data-hj-suppress ref={listRef}>
            {filtered.map((c) => {
              const isActive = c.id === activeId;
              const isRenaming = c.id === renamingId;
              return (
                <li
                  key={c.id}
                  className={`${styles.item} ${isActive ? styles.itemActive : ''}`}
                >
                  {isRenaming ? (
                    <input
                      ref={renameInputRef}
                      type="text"
                      maxLength={120}
                      className={styles.renameInput}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => commitRename(c.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !isImeComposing(e)) {
                          e.preventDefault();
                          returnFocusId.current = c.id;
                          commitRename(c.id);
                        } else if (e.key === 'Escape') {
                          e.stopPropagation();
                          if (isImeComposing(e)) return;
                          e.preventDefault();
                          returnFocusId.current = c.id;
                          cancelRename();
                        }
                      }}
                      aria-label={t('sidebar.conversationTitle')}
                    />
                  ) : (
                    <button
                      type="button"
                      className={styles.itemMain}
                      aria-current={isActive || undefined}
                      aria-busy={pendingId === c.id || undefined}
                      onClick={() => {
                        setMenuOpenFor(null);
                        if (filter) track('chat_search_result_opened');
                        onSelect(c.id);
                      }}
                    >
                      <span
                        className={styles.itemTitle}
                        id={conversationTitleId(c.id)}
                        dir="auto"
                      >
                        {c.title || t('page.newChat')}
                      </span>
                      <time dateTime={c.updatedAt} className={styles.itemMeta}>
                        {formatTime(c.updatedAt)}
                      </time>
                    </button>
                  )}

                  {!isRenaming && (
                    <div
                      className={styles.menuWrapper}
                      ref={menuOpenFor === c.id ? menuRef : undefined}
                      onBlur={(e) => {
                        if (
                          e.relatedTarget != null &&
                          !e.currentTarget.contains(e.relatedTarget)
                        )
                          setMenuOpenFor(null);
                      }}
                      onKeyDown={(e) => {
                        if (menuOpenFor !== c.id) return;
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          setMenuOpenFor(null);
                          e.currentTarget.querySelector('button')?.focus();
                        }
                        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                          e.preventDefault();
                          const items =
                            e.currentTarget.querySelectorAll<HTMLButtonElement>(
                              '[role="menuitem"]'
                            );
                          if (items[0] === document.activeElement)
                            items[1]?.focus();
                          else items[0]?.focus();
                        }
                      }}
                    >
                      <button
                        type="button"
                        className={styles.menuTrigger}
                        onClick={() => {
                          setMenuOpenFor((prev) =>
                            prev === c.id ? null : c.id
                          );
                        }}
                        aria-label={t('sidebar.actions')}
                        aria-describedby={conversationTitleId(c.id)}
                        aria-haspopup="menu"
                        aria-expanded={menuOpenFor === c.id}
                      >
                        <DotsHorizontal width={16} height={16} />
                      </button>

                      {menuOpenFor === c.id && (
                        <div
                          className={`${styles.menu} ${menuAbove ? styles.menuAbove : ''}`}
                          role="menu"
                          aria-label={t('sidebar.actions')}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className={styles.menuItem}
                            onClick={() => startRename(c.id, c.title)}
                          >
                            <PencilIcon width={16} height={16} />
                            {t('sidebar.rename')}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className={`${styles.menuItem} ${styles.menuItemDanger}`}
                            onClick={() => {
                              setMenuOpenFor(null);
                              if (conversations.length === 1) setQuery('');
                              onDelete(c.id);
                            }}
                          >
                            <TrashIcon width={16} height={16} />
                            {t('sidebar.delete')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {historyStatus === 'ready' && conversations.length >= 2 && !filter && (
          <div className={styles.sidebarFooter}>
            <button
              ref={deleteAllTriggerRef}
              type="button"
              className={styles.deleteAllBtn}
              onClick={() => setConfirmDeleteAllOpen(true)}
            >
              <TrashIcon width={15} height={15} />
              {t('sidebar.deleteAllChats')}
            </button>
          </div>
        )}
      </aside>

      {confirmDeleteAllOpen && (
        <dialog
          ref={deleteAllDialogRef}
          className={sharedStyles.dialog}
          aria-labelledby="delete-all-chats-title"
          aria-describedby="delete-all-chats-body"
        >
          <div className={sharedStyles.modalCardNarrow}>
            <div className={sharedStyles.modalHeader}>
              <h4
                id="delete-all-chats-title"
                className={sharedStyles.modalHeaderTitle}
              >
                {t('deleteAll.title')}
              </h4>
              <button
                type="button"
                aria-label={t('deleteAll.close')}
                onClick={closeConfirmDeleteAll}
                className={sharedStyles.modalClose}
              >
                &times;
              </button>
            </div>
            <section
              id="delete-all-chats-body"
              className={sharedStyles.modalBody}
            >
              {t('deleteAll.body', { count: conversations.length })}
            </section>
            <div className={sharedStyles.modalFooter}>
              <button
                ref={deleteAllCancelRef}
                type="button"
                className={sharedStyles.btnSecondary}
                onClick={closeConfirmDeleteAll}
              >
                {t('deleteAll.cancel')}
              </button>
              <button
                type="button"
                className={sharedStyles.btnDanger}
                onClick={() => {
                  closeConfirmDeleteAll();
                  onDeleteAll();
                }}
              >
                {t('deleteAll.confirm')}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  CHAT_TEMPLATE_OPTIONS,
  type ChatCardTemplate,
} from '../../lib/chat/templates';
import styles from './ChatPanel.module.css';

interface TemplateSelectorProps {
  value: ChatCardTemplate;
  onChange: (slug: ChatCardTemplate) => void;
  disabled?: boolean;
}

export function TemplateSelector({
  value,
  onChange,
  disabled,
}: TemplateSelectorProps) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const menuId = useId();

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  // The selector lives in scrollable card lists and at the bottom of the
  // composer. Anchor the menu to whichever side has room in the viewport.
  useLayoutEffect(() => {
    if (!open) return;
    function position() {
      const bounds = trigger.current?.getBoundingClientRect();
      const list = menu.current;
      if (!bounds || !list) return;
      const above = bounds.top - 16;
      const below = window.innerHeight - bounds.bottom - 16;
      const flip = below < list.scrollHeight && above > below;
      list.style.maxHeight = Math.max(0, flip ? above : below) + 'px';
      list.style.top =
        (flip ? bounds.top - list.offsetHeight - 6 : bounds.bottom + 6) + 'px';
      const left =
        document.dir === 'rtl' ? bounds.right - list.offsetWidth : bounds.left;
      list.style.left =
        Math.max(
          12,
          Math.min(left, window.innerWidth - list.offsetWidth - 12)
        ) + 'px';
    }
    position();
    menu.current
      ?.querySelector<HTMLButtonElement>('[aria-selected="true"] button')
      ?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
    };
  }, [open]);

  function navigate(e: KeyboardEvent) {
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll('button') ?? []);
    const current = items.findIndex((item) => item === document.activeElement);
    const delta = e.key === 'ArrowDown' ? 1 : -1;
    let next = (current + delta + items.length) % items.length;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = items.length - 1;
    items[next]?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (
        dropdownRef.current != null &&
        !dropdownRef.current.contains(e.target as Node) &&
        !menu.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const activeOption =
    CHAT_TEMPLATE_OPTIONS.find((o) => o.slug === value) ??
    CHAT_TEMPLATE_OPTIONS[0];

  return (
    <div className={styles.templateDropdown} ref={dropdownRef}>
      <button
        type="button"
        className={styles.templatePill}
        ref={trigger}
        aria-controls={open ? menuId : undefined}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('templateSelector.noteTypeAria', {
          label: activeOption.label,
        })}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          {t('templateSelector.noteTypeLabel', { label: activeOption.label })}
        </span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>
      {open &&
        createPortal(
          <ul
            id={menuId}
            ref={menu}
            onKeyDown={navigate}
            role="listbox"
            aria-label={t('templateSelector.listboxLabel')}
            className={styles.templateMenu}
          >
            {CHAT_TEMPLATE_OPTIONS.map((opt) => (
              <li
                key={opt.slug}
                role="option"
                aria-selected={opt.slug === value}
              >
                <button
                  type="button"
                  className={`${styles.templateMenuItem} ${opt.slug === value ? styles.templateMenuItemActive : ''}`}
                  onClick={() => {
                    close();
                    onChange(opt.slug);
                  }}
                >
                  {opt.label}
                  <span className={styles.templateMenuHint}>
                    {opt.fieldHint}
                  </span>
                </button>
              </li>
            ))}
          </ul>,
          document.body
        )}
    </div>
  );
}

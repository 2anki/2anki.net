import React from 'react';
import { useTranslation } from 'react-i18next';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import { AccountMenu } from './AccountMenu';
import { AiGiftCreditsPill } from '../AiGift/AiGiftCreditsPill';
import type { SidebarLocals } from './Sidebar';
import styles from './AppShell.module.css';

interface TopBarProps {
  email: string | null | undefined;
  locals: SidebarLocals | undefined | null;
  onLogOut: (event: React.MouseEvent<HTMLAnchorElement, MouseEvent>) => void;
  isDrawerOpen: boolean;
  onOpenDrawer: (opener: HTMLButtonElement) => void;
  onCloseDrawer: () => void;
}

export function TopBar({
  email,
  locals,
  onLogOut,
  isDrawerOpen,
  onOpenDrawer,
  onCloseDrawer,
}: Readonly<TopBarProps>) {
  const { t } = useTranslation('chrome');
  const appLanguage = useAppLanguage();
  const onBurgerClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (isDrawerOpen) onCloseDrawer();
    else onOpenDrawer(event.currentTarget);
  };
  return (
    <header className={styles.topBar} lang={appLanguage}>
      <button
        type="button"
        className={styles.mobileBurger}
        aria-label={t('nav.openNavigation')}
        aria-expanded={isDrawerOpen}
        aria-controls="app-sidebar-drawer"
        onClick={onBurgerClick}
      >
        <span aria-hidden="true" />
        <span aria-hidden="true" />
        <span aria-hidden="true" />
      </button>
      <a className={styles.mobileLogo} href="/" aria-label={t('nav.home')}>
        <img src="/mascot/Notion 1.png" alt="" />
        <span translate="no">2anki</span>
      </a>
      <div className={styles.topBarEnd}>
        <AiGiftCreditsPill signedIn className={styles.giftPill} />
        <AccountMenu email={email} locals={locals} onLogOut={onLogOut} />
      </div>
    </header>
  );
}

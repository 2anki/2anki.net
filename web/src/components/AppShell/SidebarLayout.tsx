import React, { ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import { Sidebar, SidebarFeatures, SidebarLocals } from './Sidebar';
import { TopBar } from './TopBar';
import { SkeletonPage } from '../Skeleton/Skeleton';
import { ErrorPresenter } from '../errors/ErrorPresenter';
import { AccessBanner } from '../AccessBanner/AccessBanner';
import { PlanUnlockNotice } from '../PlanUnlockNotice/PlanUnlockNotice';
import sharedStyles from '../../styles/shared.module.css';
import styles from './AppShell.module.css';

interface SidebarLayoutProps {
  email: string | null | undefined;
  emailVerified?: boolean;
  locals: SidebarLocals | undefined | null;
  features: SidebarFeatures | undefined | null;
  onLogOut: (event: React.MouseEvent<HTMLAnchorElement, MouseEvent>) => void;
  error?: Error | null;
  children: ReactNode;
}

export function SidebarLayout({
  email,
  emailVerified,
  locals,
  features,
  onLogOut,
  error,
  children,
}: Readonly<SidebarLayoutProps>) {
  const { t } = useTranslation('chrome');
  const appLanguage = useAppLanguage();
  const drawerOpener = useRef<HTMLButtonElement | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  useEffect(() => {
    if (!isDrawerOpen) {
      // The page is no longer inert. Tapping the opener need not have focused it.
      drawerOpener.current?.focus();
      drawerOpener.current = null;
      return;
    }
    const desktop = window.matchMedia?.('(min-width: 1024px)');
    const closeOnDesktop = () => {
      if (desktop.matches) setIsDrawerOpen(false);
    };
    desktop?.addEventListener?.('change', closeOnDesktop);
    return () => desktop?.removeEventListener?.('change', closeOnDesktop);
  }, [isDrawerOpen]);

  return (
    <div className={styles.shell} data-shell>
      <a href="#main-content" className={styles.skipLink} lang={appLanguage}>
        {t('nav.skipToContent')}
      </a>
      <Sidebar
        email={email}
        locals={locals}
        features={features}
        onNavigate={() => setIsDrawerOpen(false)}
        isOpen={isDrawerOpen}
        drawerId="app-sidebar-drawer"
      />
      <button
        type="button"
        data-testid="sidebar-backdrop"
        aria-hidden="true"
        tabIndex={-1}
        className={isDrawerOpen ? styles.backdropVisible : styles.backdrop}
        onClick={() => setIsDrawerOpen(false)}
      />
      <div className={styles.main} inert={isDrawerOpen}>
        <TopBar
          email={email}
          locals={locals}
          onLogOut={onLogOut}
          isDrawerOpen={isDrawerOpen}
          onOpenDrawer={(opener) => {
            drawerOpener.current = opener;
            setIsDrawerOpen(true);
          }}
          onCloseDrawer={() => setIsDrawerOpen(false)}
        />
        <AccessBanner
          passExpiresAt={locals?.passExpiresAt}
          passKind={locals?.passKind}
        />
        {emailVerified === false && <PlanUnlockNotice />}
        {error && <ErrorPresenter error={error} />}
        <main id="main-content" className={sharedStyles.flexGrow}>
          <Suspense fallback={<SkeletonPage rows={5} />}>{children}</Suspense>
        </main>
      </div>
    </div>
  );
}

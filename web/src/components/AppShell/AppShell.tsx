import React, { ReactNode, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CardMonthProvider } from '../../lib/limits/CardMonth';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import { PageLayout } from '../Layout/PageLayout';
import { SidebarFeatures, SidebarLocals } from './Sidebar';
import { SidebarLayout } from './SidebarLayout';
import { CookieBanner } from '../CookieBanner/CookieBanner';

const TOP_BAR_PATHS = new Set(['/login', '/register', '/forgot']);
const TOP_BAR_PREFIXES = ['/users/r/'];

function shouldForceTopBar(pathname: string): boolean {
  if (TOP_BAR_PATHS.has(pathname)) return true;
  return TOP_BAR_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

interface AppShellProps {
  isLoggedIn: boolean | undefined;
  email: string | null | undefined;
  emailVerified?: boolean;
  locals: SidebarLocals | undefined | null;
  features: SidebarFeatures | undefined | null;
  error?: Error | null;
  children: ReactNode;
}

export function AppShell({
  isLoggedIn,
  email,
  emailVerified,
  locals,
  features,
  error,
  children,
}: Readonly<AppShellProps>) {
  const { pathname } = useLocation();
  const [logOutError, setLogOutError] = useState<Error | null>(null);
  const shownError = error ?? logOutError;

  const onLogOut = async (
    event: React.MouseEvent<HTMLAnchorElement, MouseEvent>
  ) => {
    event.preventDefault();
    setLogOutError(null);
    try {
      await get2ankiApi().logout();
    } catch (failure) {
      setLogOutError(
        failure instanceof Error ? failure : new Error(String(failure))
      );
    }
  };

  const useSidebar = isLoggedIn === true && !shouldForceTopBar(pathname);

  if (useSidebar) {
    return (
      <CardMonthProvider>
        <SidebarLayout
          email={email}
          emailVerified={emailVerified}
          locals={locals}
          features={features}
          onLogOut={onLogOut}
          error={shownError}
        >
          <CookieBanner />
          {children}
        </SidebarLayout>
      </CardMonthProvider>
    );
  }

  return (
    <PageLayout error={shownError} isLoggedIn={isLoggedIn}>
      <CookieBanner />
      {children}
    </PageLayout>
  );
}

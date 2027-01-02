import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../lib/i18n';
import deChrome from '../../lib/i18n/locales/de/chrome.json';
import deCommon from '../../lib/i18n/locales/de/common.json';
import { Sidebar } from './Sidebar';
import { SidebarLayout } from './SidebarLayout';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/backend/getCardUsage', () => ({
  getCardUsage: vi.fn().mockResolvedValue({
    cards_used: 23,
    cards_limit: 100,
    unlimited: false,
  }),
}));

vi.mock('../../lib/backend/getAiCredits', () => ({
  getAiCredits: vi.fn().mockResolvedValue(null),
}));

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(['userLocals'], {
    user: { id: 1 },
    locals: sidebarProps.locals,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/upload']}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

const sidebarProps = {
  email: 'reader@example.com',
  locals: { patreon: false, subscriber: false, autoSyncActive: false },
  features: { kiUI: false, ops: false },
};

describe('Sidebar in German', () => {
  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('labels the sidebar landmark and the home link in German', () => {
    renderWithProviders(<Sidebar {...sidebarProps} />);

    expect(deChrome.nav.sidebarLabel).not.toBe('Main navigation');
    expect(
      screen.getByRole('complementary', { name: deChrome.nav.sidebarLabel })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: deChrome.nav.home })
    ).toBeInTheDocument();
  });

  it('labels the More tools group in German', () => {
    renderWithProviders(<Sidebar {...sidebarProps} />);

    expect(deCommon.nav.moreTools).not.toBe('More tools');
    expect(screen.getByText(deCommon.nav.moreTools)).toBeInTheDocument();
  });

  it('shows the monthly usage line in German inside the account menu', async () => {
    renderWithProviders(
      <SidebarLayout {...sidebarProps} onLogOut={vi.fn()}>
        <div>content</div>
      </SidebarLayout>
    );

    expect(deCommon.nav.accountMenu.open).not.toBe('Account menu');
    fireEvent.click(
      screen.getByRole('button', {
        name: new RegExp(`^${deCommon.nav.accountMenu.open}`),
      })
    );
    const menu = screen.getByRole('dialog', {
      name: deCommon.nav.accountMenu.open,
    });
    const suffix = deCommon.nav.cardsThisMonth.replace('{{limit}}', '100');
    expect(await within(menu).findByText(`/ ${suffix}`)).toBeInTheDocument();
    expect(
      within(menu).getByRole('link', { name: deCommon.nav.accountMenu.upgrade })
    ).toHaveAttribute('href', '/pricing/?from=avatar');
  });

  it('shows the free plan card in German', async () => {
    renderWithProviders(<Sidebar {...sidebarProps} />);

    expect(deChrome.planCard.label).not.toBe('Your plan');
    const card = await screen.findByRole('region', {
      name: deChrome.planCard.label,
    });
    expect(within(card).getByText(deChrome.planCard.freePlan)).toBeVisible();
    expect(card).toHaveTextContent(
      `23 / ${deCommon.nav.cardsThisMonth.replace('{{limit}}', '100')}`
    );
    expect(
      within(card).getByRole('link', { name: deCommon.nav.accountMenu.upgrade })
    ).toHaveAttribute('href', '/pricing/?from=sidebar');
  });

  it('translates the collapse rail aria-label in German', () => {
    renderWithProviders(<Sidebar {...sidebarProps} />);

    expect(deChrome.nav.collapseSidebar).not.toBe('Collapse sidebar');
    expect(
      screen.getByRole('button', { name: deChrome.nav.collapseSidebar })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Collapse sidebar' })
    ).not.toBeInTheDocument();
  });

  it('translates the collapse and expand button names and tooltips in German', () => {
    renderWithProviders(<Sidebar {...sidebarProps} />);
    const rail = screen.getByRole('button', {
      name: deChrome.nav.collapseSidebar,
    });

    expect(deChrome.nav.collapse).not.toBe('Collapse');
    expect(rail).toHaveTextContent(deChrome.nav.collapse);
    expect(rail).toHaveAttribute('title', deChrome.nav.collapseSidebar);

    fireEvent.click(rail);

    expect(deChrome.nav.expand).not.toBe('Expand');
    expect(
      screen.getByRole('button', { name: deChrome.nav.expandSidebar })
    ).toHaveTextContent(deChrome.nav.expand);
    expect(rail).toHaveAttribute('title', deChrome.nav.expandSidebar);
  });

  it('translates the skip link in the layout', () => {
    renderWithProviders(
      <SidebarLayout {...sidebarProps} onLogOut={vi.fn()}>
        <div>content</div>
      </SidebarLayout>
    );

    expect(deChrome.nav.skipToContent).not.toBe('Skip to content');
    expect(
      screen.getByRole('link', { name: deChrome.nav.skipToContent })
    ).toHaveAttribute('href', '#main-content');
  });
});

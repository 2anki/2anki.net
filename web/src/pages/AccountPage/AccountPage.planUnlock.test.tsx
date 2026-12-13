import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../lib/i18n';
import AccountPage from './AccountPage';

const NOW = new Date('2027-01-08T12:00:00.000Z');
const IN_FINAL_WEEK = '2027-01-10T23:30:00.000Z';
const POINTER =
  'Confirm your email in “Unlock your plan” above, then renew here.';
const LOG_OUT_STEPS =
  /Log out, choose “Email me a sign-in link” on the sign-in page/;
const EFFECTS = /your password stops working/;

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function stubServer(planUnlock: unknown) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('users/debug/locals')) {
      return jsonResponse({
        locals: {
          owner: 1,
          patreon: false,
          subscriptionInfo: null,
          planSource: 'stripe',
          passKind: '120d',
          passExpiresAt: IN_FINAL_WEEK,
          subscriber: true,
          semesterRenewalOpen: true,
          semesterRenewalNeedsConfirmedEmail: true,
        },
        linked_email: '',
        user: {
          id: 1,
          name: 'Learner',
          email: 'learner@example.com',
          patreon: false,
          email_verified: false,
        },
        features: { kiUI: false },
      });
    }
    if (url.includes('plan-unlock')) {
      return jsonResponse(planUnlock);
    }
    if (url.includes('pricing') || url.includes('prices')) {
      return jsonResponse({ passes: { '120d': { display: '$29' } } });
    }
    return jsonResponse({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderAccountPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/account']}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Semester Pass renewal for a holder locked out of a plan on their address', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('points at the Unlock your plan prompt instead of repeating the sign-out steps and effects', async () => {
    stubServer({
      locked: true,
      email: 'learner@example.com',
      methods: ['email'],
    });
    renderAccountPage();

    const region = await screen.findByRole('region', {
      name: 'Semester Pass renewal',
    });
    expect(await within(region).findByText(POINTER)).toBeInTheDocument();
    expect(within(region).queryByText(LOG_OUT_STEPS)).toBeNull();
    expect(within(region).queryByText(EFFECTS)).toBeNull();
    expect(within(region).queryByRole('button')).toBeNull();
  });

  it('keeps the sign-out steps when the server reports no locked plan to unlock', async () => {
    const fetchMock = stubServer({ locked: false });
    renderAccountPage();

    const region = await screen.findByRole('region', {
      name: 'Semester Pass renewal',
    });
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes('plan-unlock')
        )
      ).toBe(true)
    );
    expect(within(region).getByText(LOG_OUT_STEPS)).toBeInTheDocument();
    expect(within(region).getByText(EFFECTS)).toBeInTheDocument();
    expect(within(region).queryByText(POINTER)).toBeNull();
  });
});

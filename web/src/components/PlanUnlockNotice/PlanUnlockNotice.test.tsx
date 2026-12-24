import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

import { track } from '../../lib/analytics/track';
import { PlanUnlockNotice } from './PlanUnlockNotice';
import { mockDevice } from '../../test/mockDevice';

const ADDRESS = 'payer@example.com';
const TITLE = 'Unlock your plan';

type Answer = { status: number; body: unknown };

function mockServer(planUnlock: unknown, magicLink: Answer = ok({})) {
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      body: init?.body == null ? null : JSON.parse(String(init.body)),
    });
    const answer = url.includes('plan-unlock') ? ok(planUnlock) : magicLink;
    return {
      ok: answer.status < 400,
      status: answer.status,
      redirected: false,
      json: async () => answer.body,
    };
  }) as unknown as typeof fetch;
  return calls;
}

function ok(body: unknown): Answer {
  return { status: 200, body };
}

const locked = (methods: string[]) => ({
  locked: true,
  email: ADDRESS,
  methods,
});

const renderNotice = (path = '/upload') =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[path]}>
        <PlanUnlockNotice />
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('PlanUnlockNotice', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
  });

  test('shows a locked-out payer its own address and records the impression', async () => {
    mockServer(locked(['email', 'google']));
    renderNotice('/notion');

    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(
      screen.getByText(
        `A plan was bought with ${ADDRESS}, and this account hasn't confirmed that address yet. Confirm it here to use the plan.`
      )
    ).toBeInTheDocument();
    expect(track).toHaveBeenCalledWith('plan_unlock_shown', {
      surface: 'notion',
      methods: ['email', 'google'],
    });
  });

  test('shows nothing for an account that is not locked out', async () => {
    mockServer({ locked: false });
    renderNotice();

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(track).not.toHaveBeenCalled();
  });

  test('shows nothing when the read fails', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    renderNotice();

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });

  test('offers only the providers the server says are configured', async () => {
    mockServer(locked(['email', 'apple']));
    renderNotice();

    await screen.findByText(TITLE);
    expect(
      screen.getByRole('link', { name: /Sign in with Apple/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Google/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Microsoft/ })).toBeNull();
  });

  test('sends each provider back to the page the payer was on', async () => {
    mockServer(locked(['google', 'microsoft']));
    renderNotice('/pricing');

    await screen.findByText(TITLE);
    const google = screen.getByRole('link', { name: /Google/ });
    expect(google).toHaveAttribute(
      'href',
      '/api/users/auth/google/init?redirect=%2Fpricing'
    );
    expect(screen.getByRole('link', { name: /Microsoft/ })).toHaveAttribute(
      'href',
      '/api/users/auth/microsoft/init?redirect=%2Fpricing'
    );
    expect(
      screen.queryByRole('button', { name: 'Email me a sign-in link' })
    ).toBeNull();

    fireEvent.click(google);
    expect(track).toHaveBeenCalledWith('plan_unlock_method_chosen', {
      method: 'google',
      surface: 'pricing',
    });
  });

  test('emails a sign-in link to the payer address that returns to this page', async () => {
    const calls = mockServer(locked(['email']), ok({ message: 'ok' }));
    renderNotice('/account');

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a sign-in link' })
    );

    expect(
      await screen.findByText(
        `Sign-in link sent to ${ADDRESS}. Open it in this browser and the plan unlocks.`
      )
    ).toBeInTheDocument();
    expect(calls.find((call) => call.url.includes('magic-link'))?.body).toEqual(
      { email: ADDRESS, purpose: 'login', redirect: '/account' }
    );
    expect(track).toHaveBeenCalledWith('plan_unlock_method_chosen', {
      method: 'email',
      surface: 'account',
    });
  });

  test('points a payer whose address bounced to the providers', async () => {
    mockServer(
      locked(['email', 'google']),
      ok({ message: 'suppressed', suppressed: true })
    );
    renderNotice();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a sign-in link' })
    );

    expect(
      await screen.findByText(/Sign in below with the same address/)
    ).toBeInTheDocument();
  });

  test('points a payer whose address bounced to support when no provider is configured', async () => {
    mockServer(
      locked(['email']),
      ok({ message: 'suppressed', suppressed: true })
    );
    renderNotice();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a sign-in link' })
    );

    expect(
      await screen.findByText(/Write to support@2anki.net to restore it/)
    ).toBeInTheDocument();
  });

  test('says the link did not go out when the request fails', async () => {
    mockServer(locked(['email']), { status: 500, body: {} });
    renderNotice();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a sign-in link' })
    );

    expect(
      await screen.findByText("Couldn't send the link. Try again in a minute.")
    ).toBeInTheDocument();
  });

  test('sends a payer with no configured way in to support', async () => {
    mockServer(locked([]));
    renderNotice();

    expect(
      await screen.findByText(
        'Write to support@2anki.net to confirm this address.'
      )
    ).toBeInTheDocument();
  });

  test('says what confirming does to other sessions and the password', async () => {
    mockServer(locked(['email']));
    renderNotice();

    expect(
      await screen.findByText(/your password stops working/)
    ).toBeInTheDocument();
  });

  describe('inside an in-app browser', () => {
    const NOTICE = /Google sign-in doesn't work in this app's built-in browser/;
    let restoreDevice = () => {};

    afterEach(() => {
      restoreDevice();
    });

    test('explains Google sign-in when Google is offered', async () => {
      restoreDevice = mockDevice('instagramIphone');
      mockServer(locked(['email', 'google']));
      renderNotice('/pricing');

      await screen.findByText(TITLE);
      expect(screen.getByText(NOTICE)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Google/ })).toHaveAttribute(
        'href',
        '/api/users/auth/google/init?redirect=%2Fpricing'
      );
    });

    test('says nothing about Google when Google is not offered', async () => {
      restoreDevice = mockDevice('instagramIphone');
      mockServer(locked(['email', 'apple']));
      renderNotice();

      await screen.findByText(TITLE);
      expect(screen.queryByText(NOTICE)).toBeNull();
    });
  });
  test('says Google sign-in is unavailable beside the Google button, which stays', async () => {
    mockServer(locked(['email', 'google']));
    renderNotice();

    expect(
      await screen.findByText(
        'Google sign-in isn’t working right now. Use “Email me a sign-in link” with the same email address.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Google/ })).toBeInTheDocument();
  });

  test('shows no Google notice when Google is not offered', async () => {
    mockServer(locked(['email', 'apple']));
    renderNotice();

    await screen.findByText(TITLE);
    expect(screen.queryByText(/Google sign-in/)).toBeNull();
  });
});

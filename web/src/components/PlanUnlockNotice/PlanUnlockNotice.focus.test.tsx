import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import i18n from '../../lib/i18n';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

import { PlanUnlockNotice } from './PlanUnlockNotice';

const ADDRESS = 'payer@example.com';
const SEND = 'Email me a sign-in link';

function mockServer(methods: string[]) {
  const magicLinkCalls: string[] = [];
  globalThis.fetch = vi.fn(async (url: string) => {
    if (url.includes('magic-link')) magicLinkCalls.push(url);
    const body = url.includes('plan-unlock')
      ? { locked: true, email: ADDRESS, methods }
      : { message: 'ok' };
    return {
      ok: true,
      status: 200,
      redirected: false,
      json: async () => body,
    };
  }) as unknown as typeof fetch;
  return magicLinkCalls;
}

const renderNotice = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={['/account']}>
        <PlanUnlockNotice />
      </MemoryRouter>
    </QueryClientProvider>
  );

describe('PlanUnlockNotice focus and live region', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
  });

  test('mounts an empty status region before anything is sent', async () => {
    mockServer(['email']);
    renderNotice();

    await screen.findByRole('button', { name: SEND });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  test('keeps focus on the send button after the link goes out, and fills the same status region', async () => {
    const magicLinkCalls = mockServer(['email']);
    renderNotice();

    const button = await screen.findByRole('button', { name: SEND });
    const status = screen.getByRole('status');
    button.focus();
    fireEvent.click(button);

    await screen.findByText(
      `Sign-in link sent to ${ADDRESS}. Open it in this browser and the plan unlocks.`
    );
    expect(screen.getByRole('status')).toBe(status);
    expect(document.activeElement).toBe(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(button);
    expect(magicLinkCalls).toHaveLength(1);
  });

  test.each(['de', 'ja'])(
    'keeps the provider sign-in labels verbatim in %s, as the sign-in page does',
    async (lang) => {
      await i18n.changeLanguage(lang);
      mockServer(['google', 'apple', 'microsoft']);
      renderNotice();

      for (const label of [
        'Sign in with Google',
        'Sign in with Apple',
        'Sign in with Microsoft',
      ]) {
        expect(
          await screen.findByRole('link', { name: new RegExp(label) })
        ).toBeInTheDocument();
      }
    }
  );
});

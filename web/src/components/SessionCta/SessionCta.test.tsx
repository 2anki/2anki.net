import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VISITOR_STATES } from '../../test/visitorStates';
import { SessionCta } from './SessionCta';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function answerSession(userLocals: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        url === '/api/users/debug/locals' ? json(userLocals) : json({})
      )
    )
  );
}

function holdSession(): (userLocals: unknown) => void {
  let release: (userLocals: unknown) => void = () => {};
  const pending = new Promise<Response>((resolve) => {
    release = (userLocals) => resolve(json(userLocals));
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url === '/api/users/debug/locals' ? pending : Promise.resolve(json({}))
    )
  );
  return release;
}

function renderCta() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionCta
        signedIn={<a href="/open">Open the tool</a>}
        signedOut={<a href="/register">Sign up first</a>}
        pending={<a href="/open">Go to the tool</a>}
        signedOutReserveClassName="reserve"
      />
    </QueryClientProvider>
  );
}

const SIGNED_OUT = VISITOR_STATES.filter((state) => !state.isLoggedIn).map(
  (state) => [state.name, state] as const
);
const SIGNED_IN = VISITOR_STATES.filter((state) => state.isLoggedIn).map(
  (state) => [state.name, state] as const
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.auth;
});

describe('SessionCta', () => {
  it.each(SIGNED_OUT)(
    'shows %s the signed-out call to action',
    async (_, state) => {
      answerSession(state.userLocals);
      renderCta();

      expect(
        await screen.findByRole('link', { name: 'Sign up first' })
      ).toHaveAttribute('href', '/register');
      expect(screen.queryByRole('link', { name: 'Open the tool' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Go to the tool' })).toBeNull();
    }
  );

  it.each([
    [
      'a signed-out visitor',
      { user: {}, features: { thinDeckAiOffer: true } },
      'Sign up first',
    ],
    [
      'a signed-in visitor',
      {
        user: { id: 7 },
        locals: { owner: 7 },
        features: { thinDeckAiOffer: true },
      },
      'Open the tool',
    ],
  ])(
    'shows %s the same call to action with the thin-deck AI offer on',
    async (_, userLocals, expected) => {
      answerSession(userLocals);
      renderCta();

      expect(
        await screen.findByRole('link', { name: expected })
      ).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Go to the tool' })).toBeNull();
    }
  );

  it.each(SIGNED_IN)(
    'shows %s the signed-in call to action',
    async (_, state) => {
      answerSession(state.userLocals);
      renderCta();

      expect(
        await screen.findByRole('link', { name: 'Open the tool' })
      ).toHaveAttribute('href', '/open');
      expect(screen.queryByRole('link', { name: 'Sign up first' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Go to the tool' })).toBeNull();
    }
  );

  it.each([
    ['a session cookie', '1'],
    ['no session cookie', undefined],
  ])(
    'shows the neutral call to action while the session loads with %s',
    (_, hint) => {
      if (hint != null) document.documentElement.dataset.auth = hint;
      holdSession();
      renderCta();

      expect(
        screen.getByRole('link', { name: 'Go to the tool' })
      ).toHaveAttribute('href', '/open');
      expect(screen.queryByRole('link', { name: 'Sign up first' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Open the tool' })).toBeNull();
    }
  );

  it('holds the signed-out space while loading for a visitor with no session cookie', () => {
    holdSession();
    const { container } = renderCta();

    const reserve = container.querySelector('.reserve');
    expect(reserve).not.toBeNull();
    expect(reserve).toHaveAttribute('aria-hidden', 'true');
    expect(reserve?.textContent).toBe('');
  });

  it('holds no signed-out space while loading for a visitor with a session cookie', () => {
    document.documentElement.dataset.auth = '1';
    holdSession();
    const { container } = renderCta();

    expect(container.querySelector('.reserve')).toBeNull();
  });

  it('drops the held space once the session answers', async () => {
    const release = holdSession();
    const { container } = renderCta();

    await act(async () => {
      release(VISITOR_STATES[0].userLocals);
    });

    expect(
      await screen.findByRole('link', { name: 'Sign up first' })
    ).toBeInTheDocument();
    expect(container.querySelector('.reserve')).toBeNull();
  });

  it('offers sign-up when a session cookie turns out to have no session', async () => {
    document.documentElement.dataset.auth = '1';
    const release = holdSession();
    renderCta();
    expect(screen.getByRole('link', { name: 'Go to the tool' })).toBeVisible();

    await act(async () => {
      release({ user: { email_verified: false }, locals: {} });
    });

    expect(
      await screen.findByRole('link', { name: 'Sign up first' })
    ).toBeInTheDocument();
  });
});

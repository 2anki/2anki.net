import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PhotoToDeckStart } from './PhotoToDeckStart';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const fetchMock = vi.fn();

function answerSession(user: Record<string, unknown>) {
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/api/users/debug/locals' ? json({ user, locals: {} }) : json({})
    )
  );
  vi.stubGlobal('fetch', fetchMock);
}

function renderStart() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PhotoToDeckStart source="/convert/photo-to-anki" />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function trackedEvents() {
  return fetchMock.mock.calls
    .filter(([url]) => url === '/api/events/track')
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));
}

function holdSession() {
  let release: (user: Record<string, unknown>) => void = () => {};
  const pending = new Promise<Response>((resolve) => {
    release = (user) => resolve(json({ user, locals: {} }));
  });
  fetchMock.mockImplementation((url: string) =>
    url === '/api/users/debug/locals' ? pending : Promise.resolve(json({}))
  );
  vi.stubGlobal('fetch', fetchMock);
  return release;
}

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.auth;
});

describe('PhotoToDeckStart', () => {
  it('sends a signed-out visitor to sign up, then on to Photo to Deck', async () => {
    answerSession({ email_verified: false });
    renderStart();

    const link = await screen.findByRole('link', {
      name: 'Create a free account',
    });
    const target = new URL(link.getAttribute('href') ?? '', 'https://x.test');
    expect(target.pathname).toBe('/register');
    expect(target.searchParams.get('redirect')).toBe('/photo-to-deck');
    expect(target.searchParams.get('source')).toBe('/convert/photo-to-anki');
    expect(
      screen.getByText('5 photos a month are free with an account.')
    ).toBeInTheDocument();
  });

  it('opens Photo to Deck straight away for a signed-in visitor', async () => {
    answerSession({ id: 42, email: 'reader@example.com' });
    renderStart();

    const link = await screen.findByRole('link', {
      name: 'Open Photo to Deck',
    });
    expect(link).toHaveAttribute('href', '/photo-to-deck');
    expect(
      screen.queryByText('5 photos a month are free with an account.')
    ).not.toBeInTheDocument();
  });

  it('never offers sign-up to a signed-in visitor while the session loads', async () => {
    document.documentElement.dataset.auth = '1';
    const release = holdSession();
    renderStart();

    const loadingLink = screen.getByRole('link', {
      name: 'Open Photo to Deck',
    });
    expect(loadingLink).toHaveAttribute('href', '/photo-to-deck');
    expect(
      screen.queryByRole('link', { name: 'Create a free account' })
    ).not.toBeInTheDocument();

    fireEvent.click(loadingLink);
    expect(trackedEvents()).toContainEqual({
      name: 'photo_landing_start_clicked',
      props: { path: '/convert/photo-to-anki', signed_in: null },
    });

    await act(async () => {
      release({ id: 42 });
    });
    expect(
      screen.getByRole('link', { name: 'Open Photo to Deck' })
    ).toHaveAttribute('href', '/photo-to-deck');
    expect(
      screen.queryByRole('link', { name: 'Create a free account' })
    ).not.toBeInTheDocument();
  });

  it('offers sign-up the moment an expired cookie turns out to have no session', async () => {
    document.documentElement.dataset.auth = '1';
    const release = holdSession();
    renderStart();
    expect(
      screen.getByRole('link', { name: 'Open Photo to Deck' })
    ).toHaveAttribute('href', '/photo-to-deck');

    await act(async () => {
      release({ email_verified: false });
    });

    const signUp = await screen.findByRole('link', {
      name: 'Create a free account',
    });
    expect(
      new URL(signUp.getAttribute('href') ?? '', 'https://x.test').pathname
    ).toBe('/register');
    expect(
      screen.queryByRole('link', { name: 'Open Photo to Deck' })
    ).not.toBeInTheDocument();
  });

  it('records a signed-out click when a session cookie hint loads as signed out', async () => {
    document.documentElement.dataset.auth = '1';
    answerSession({ email_verified: false });
    renderStart();

    fireEvent.click(
      await screen.findByRole('link', { name: 'Create a free account' })
    );

    expect(trackedEvents()).toContainEqual({
      name: 'photo_landing_start_clicked',
      props: { path: '/convert/photo-to-anki', signed_in: false },
    });
  });

  it('records a signed-in click once the session has loaded', async () => {
    answerSession({ id: 42 });
    renderStart();

    fireEvent.click(
      await screen.findByRole('link', { name: 'Open Photo to Deck' })
    );

    expect(trackedEvents()).toContainEqual({
      name: 'photo_landing_start_clicked',
      props: { path: '/convert/photo-to-anki', signed_in: true },
    });
  });

  it('records a click made before the session loads as unknown', () => {
    holdSession();
    renderStart();

    fireEvent.click(
      screen.getByRole('link', { name: 'Create a free account' })
    );

    expect(trackedEvents()).toContainEqual({
      name: 'photo_landing_start_clicked',
      props: { path: '/convert/photo-to-anki', signed_in: null },
    });
  });
});

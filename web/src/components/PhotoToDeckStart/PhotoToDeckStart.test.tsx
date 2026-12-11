import { fireEvent, render, screen } from '@testing-library/react';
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

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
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

  it('records which page the visitor started from', async () => {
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
});

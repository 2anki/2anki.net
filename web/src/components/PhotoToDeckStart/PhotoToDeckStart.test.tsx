import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VISITOR_STATES } from '../../test/visitorStates';
import { PhotoToDeckStart } from './PhotoToDeckStart';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const fetchMock = vi.fn();

function answerSession(user: Record<string, unknown>) {
  answerLocals({ user, locals: {} });
}

function answerLocals(userLocals: unknown) {
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/api/users/debug/locals' ? json(userLocals) : json({})
    )
  );
  vi.stubGlobal('fetch', fetchMock);
}

function renderStartIn() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PhotoToDeckStart source="/convert/photo-to-anki" />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderStart(): QueryClient {
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <PhotoToDeckStart source="/convert/photo-to-anki" />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return queryClient;
}

function failSession() {
  fetchMock.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/api/users/debug/locals'
        ? new Response('{}', { status: 500 })
        : json({})
    )
  );
  vi.stubGlobal('fetch', fetchMock);
}

async function untilSessionLoads(queryClient: QueryClient) {
  await waitFor(() =>
    expect(queryClient.getQueryState(['userLocals'])?.status).toBe('success')
  );
}

async function untilSessionFails(queryClient: QueryClient) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  await waitFor(() =>
    expect(queryClient.getQueryState(['userLocals'])?.status).toBe('error')
  );
}

function clickStart(name: string) {
  fireEvent.click(screen.getByRole('link', { name }));
}

function lastStartEvent() {
  return trackedEvents()
    .filter((event) => event.name === 'photo_landing_start_clicked')
    .at(-1);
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
  cleanup();
  vi.useRealTimers();
  onlineManager.setOnline(true);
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
    const queryClient = renderStart();
    await untilSessionLoads(queryClient);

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

  it('records a signed-out click once a session without a cookie hint has loaded', async () => {
    const release = holdSession();
    const queryClient = renderStart();

    await act(async () => {
      release({ email_verified: false });
    });
    await waitFor(() =>
      expect(queryClient.getQueryState(['userLocals'])?.status).toBe('success')
    );

    clickStart('Create a free account');
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: false,
    });
  });

  it('keeps a hinted visitor on Photo to Deck when the session request fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    document.documentElement.dataset.auth = '1';
    failSession();
    const queryClient = renderStart();

    await untilSessionFails(queryClient);

    expect(
      screen.queryByRole('link', { name: 'Create a free account' })
    ).not.toBeInTheDocument();
    clickStart('Open Photo to Deck');
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: null,
    });
  });

  it('records an unhinted click after a failed session request as unknown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    failSession();
    const queryClient = renderStart();

    await untilSessionFails(queryClient);

    expect(
      screen.queryByRole('link', { name: 'Create a free account' })
    ).not.toBeInTheDocument();
    clickStart('Open Photo to Deck');
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: null,
    });
  });

  it('treats a session request paused while offline as unknown', async () => {
    onlineManager.setOnline(false);
    document.documentElement.dataset.auth = '1';
    answerSession({ id: 42 });
    const queryClient = renderStart();

    await waitFor(() =>
      expect(queryClient.getQueryState(['userLocals'])?.fetchStatus).toBe(
        'paused'
      )
    );

    clickStart('Open Photo to Deck');
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: null,
    });
  });

  it('treats a paused session with no cookie hint as unknown', async () => {
    onlineManager.setOnline(false);
    answerSession({ id: 42 });
    const queryClient = renderStart();

    await waitFor(() =>
      expect(queryClient.getQueryState(['userLocals'])?.fetchStatus).toBe(
        'paused'
      )
    );

    expect(
      screen.queryByRole('link', { name: 'Create a free account' })
    ).not.toBeInTheDocument();
    clickStart('Open Photo to Deck');
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: null,
    });
  });

  it('keeps the last good session when a later refetch fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    answerSession({ id: 42 });
    const queryClient = renderStart();
    await screen.findByRole('link', { name: 'Open Photo to Deck' });

    failSession();
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['userLocals'] });
    });
    await untilSessionFails(queryClient);

    expect(
      screen.queryByRole('link', { name: 'Create a free account' })
    ).not.toBeInTheDocument();
    clickStart('Open Photo to Deck');
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: true,
    });
  });

  it('treats a signed-in account with an unverified email as signed in', async () => {
    answerSession({ id: 42, email_verified: false });
    const queryClient = renderStart();
    await untilSessionLoads(queryClient);

    fireEvent.click(
      await screen.findByRole('link', { name: 'Open Photo to Deck' })
    );

    expect(
      screen.queryByRole('link', { name: 'Create a free account' })
    ).not.toBeInTheDocument();
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: true,
    });
  });

  it('keeps the loaded session while it refetches', async () => {
    answerSession({ id: 42 });
    const queryClient = renderStart();
    await screen.findByRole('link', { name: 'Open Photo to Deck' });

    holdSession();
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['userLocals'] });
    });
    await waitFor(() =>
      expect(queryClient.getQueryState(['userLocals'])?.fetchStatus).toBe(
        'fetching'
      )
    );

    clickStart('Open Photo to Deck');
    expect(lastStartEvent()?.props).toEqual({
      path: '/convert/photo-to-anki',
      signed_in: true,
    });
  });

  it('records a signed-in click once the session has loaded', async () => {
    answerSession({ id: 42 });
    const queryClient = renderStart();
    await untilSessionLoads(queryClient);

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

    fireEvent.click(screen.getByRole('link', { name: 'Open Photo to Deck' }));

    expect(trackedEvents()).toContainEqual({
      name: 'photo_landing_start_clicked',
      props: { path: '/convert/photo-to-anki', signed_in: null },
    });
  });
  it.each(VISITOR_STATES.map((state) => [state.name, state] as const))(
    'shows %s the start that matches the loaded session',
    async (_, state) => {
      answerLocals(state.userLocals);
      const queryClient = renderStart();
      await untilSessionLoads(queryClient);

      const expected = state.isLoggedIn
        ? 'Open Photo to Deck'
        : 'Create a free account';
      const other = state.isLoggedIn
        ? 'Create a free account'
        : 'Open Photo to Deck';
      expect(
        await screen.findByRole('link', { name: expected })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('link', { name: other })
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText('5 photos a month are free with an account.') != null
      ).toBe(!state.isLoggedIn);
      clickStart(expected);
      expect(lastStartEvent()?.props).toEqual({
        path: '/convert/photo-to-anki',
        signed_in: state.isLoggedIn,
      });
    }
  );

  it.each([
    ['a session cookie', '1'],
    ['no session cookie', undefined],
  ])(
    'opens Photo to Deck, true for every visitor, while the session loads with %s',
    (_, hint) => {
      if (hint != null) document.documentElement.dataset.auth = hint;
      holdSession();
      renderStart();

      expect(
        screen.getByRole('link', { name: 'Open Photo to Deck' })
      ).toHaveAttribute('href', '/photo-to-deck');
      expect(
        screen.queryByRole('link', { name: 'Create a free account' })
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText('5 photos a month are free with an account.')
      ).not.toBeInTheDocument();
    }
  );

  it('holds the free-photos line open while loading with no session cookie', () => {
    holdSession();
    const { container } = renderStartIn();

    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
  });

  it('holds no line open while loading with a session cookie', () => {
    document.documentElement.dataset.auth = '1';
    holdSession();
    const { container } = renderStartIn();

    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  });
});

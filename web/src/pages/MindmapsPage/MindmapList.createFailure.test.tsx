import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const { mockNavigate } = vi.hoisted(() => ({ mockNavigate: vi.fn() }));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );
  return { ...actual, useNavigate: () => mockNavigate };
});

import { track } from '../../lib/analytics/track';
import { MindmapList } from './MindmapList';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const freeSlotAccess = {
  hasUnlimited: false,
  currentCount: 1,
  freeMapLimit: 25,
  maxNodesPerMap: 250,
  canUpgrade: false,
};

type CreateReply = () => Promise<Response>;

let createReplies: CreateReply[] = [];
let createCalls = 0;
let listCalls = 0;

function fakeServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (url === '/api/mindmaps' && method === 'POST') {
    const reply = createReplies[createCalls] ?? createReplies.at(-1);
    createCalls += 1;
    if (reply == null) throw new Error('no create reply set');
    return reply();
  }
  if (url === '/api/mindmaps') {
    listCalls += 1;
    return Promise.resolve(
      jsonResponse(200, { maps: [], access: freeSlotAccess })
    );
  }
  return Promise.resolve(jsonResponse(404, {}));
}

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(MemoryRouter, null, children)
  );
}

async function clickNewMap() {
  const buttons = await screen.findAllByRole('button', { name: 'New map' });
  fireEvent.click(buttons[0]);
}

describe('MindmapList when the server refuses a new map', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    vi.mocked(track).mockClear();
    createReplies = [];
    createCalls = 0;
    listCalls = 0;
    vi.stubGlobal('fetch', vi.fn(fakeServer));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the limit page with the cap the server sent on a 402', async () => {
    createReplies = [
      () =>
        Promise.resolve(
          jsonResponse(402, {
            code: 'mindmap_limit',
            message: 'Mind map limit reached (25)',
            limit: 25,
          })
        ),
    ];
    render(createElement(MindmapList), { wrapper });

    await clickNewMap();

    expect(
      await screen.findByRole('heading', {
        name: "You've reached your limit of 25 mind maps",
      })
    ).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('reloads the plan and map count after a 402', async () => {
    createReplies = [
      () =>
        Promise.resolve(
          jsonResponse(402, { code: 'mindmap_limit', message: 'x', limit: 25 })
        ),
    ];
    render(createElement(MindmapList), { wrapper });
    await clickNewMap();
    await waitFor(() => expect(listCalls).toBe(1));
    await screen.findByRole('heading', { name: /reached your limit/ });

    await waitFor(() => expect(listCalls).toBe(2));
  });

  it.each([
    ['a server error', () => Promise.resolve(jsonResponse(500, {}))],
    ['a network failure', () => Promise.reject(new TypeError('offline'))],
  ])(
    'says the map was not created and offers a retry after %s',
    async (_label, failure) => {
      createReplies = [
        failure,
        () => Promise.resolve(jsonResponse(201, { id: 'm9' })),
      ];
      render(createElement(MindmapList), { wrapper });

      await clickNewMap();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(
        "Couldn't create the mind map. Try again."
      );
      expect(mockNavigate).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith('/mindmaps/m9')
      );
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );

  it('tells a signed-out user to sign in, with a link, instead of blaming the connection', async () => {
    createReplies = [
      () => Promise.resolve(jsonResponse(401, { message: 'Unauthorized' })),
      () => Promise.resolve(jsonResponse(201, { id: 'm9' })),
    ];
    render(createElement(MindmapList), { wrapper });

    await clickNewMap();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "You're signed out. Sign in again, then create the mind map."
    );
    const signIn = within(alert).getByRole('link', { name: 'Sign in' });
    expect(signIn).toHaveAttribute('href', '/login?redirect=/mindmaps');
    expect(signIn).toHaveAttribute('target', '_blank');
    expect(mockNavigate).not.toHaveBeenCalled();

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/mindmaps/m9')
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends one create request while the first is still pending', async () => {
    let finish: (response: Response) => void = () => {};
    createReplies = [
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    ];
    render(createElement(MindmapList), { wrapper });

    const buttons = await screen.findAllByRole('button', { name: 'New map' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[0]);
    // Enter in the topic field can submit independently of a pointer click.
    fireEvent.submit(screen.getByRole('textbox').closest('form')!);
    await waitFor(() => expect(createCalls).toBe(1));
    finish(jsonResponse(201, { id: 'm7' }));

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/mindmaps/m7')
    );
    expect(createCalls).toBe(1);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('neither records mindmap_created nor navigates when the create reply has no id', async () => {
    createReplies = [() => Promise.resolve(jsonResponse(201, {}))];
    render(createElement(MindmapList), { wrapper });

    await clickNewMap();

    await waitFor(() => expect(createCalls).toBe(1));
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: 'New map' })[0]
      ).toBeEnabled()
    );
    expect(track).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

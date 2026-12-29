import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

import { MindmapList } from './MindmapList';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const unlimitedAboveTheCap = {
  hasUnlimited: true,
  currentCount: 30,
  freeMapLimit: 25,
  maxNodesPerMap: 250,
  canUpgrade: false,
};

let createReplies: Response[] = [];

function fakeServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (url === '/api/mindmaps' && method === 'POST') {
    const reply = createReplies.shift();
    if (reply == null) throw new Error('no create reply set');
    return Promise.resolve(reply);
  }
  if (url === '/api/mindmaps') {
    return Promise.resolve(
      jsonResponse(200, { maps: [], access: unlimitedAboveTheCap })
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

describe('MindmapList create failure for an unlimited user above the cap', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    createReplies = [];
    vi.stubGlobal('fetch', vi.fn(fakeServer));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers Try again after a server error instead of the limit page', async () => {
    createReplies = [jsonResponse(500, {}), jsonResponse(201, { id: 'm9' })];
    render(createElement(MindmapList), { wrapper });

    const buttons = await screen.findAllByRole('button', { name: 'New map' });
    fireEvent.click(buttons[0]);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't create the mind map. Try again.");
    expect(
      screen.queryByRole('heading', { name: /reached your limit/ })
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/mindmaps/m9')
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

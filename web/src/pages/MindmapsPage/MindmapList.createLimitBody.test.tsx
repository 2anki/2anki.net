import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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

const freeSlotAccess = {
  hasUnlimited: false,
  currentCount: 1,
  freeMapLimit: 25,
  maxNodesPerMap: 250,
  canUpgrade: false,
};

const freeAccess = {
  hasUnlimited: false,
  currentCount: 1,
  freeMapLimit: 3,
  maxNodesPerMap: 50,
  canUpgrade: true,
};

let listAccess = freeSlotAccess;

type CreateReply = () => Promise<Response>;

let createReplies: CreateReply[] = [];
let createCalls = 0;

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
    return Promise.resolve(jsonResponse(200, { maps: [], access: listAccess }));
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

describe('MindmapList when the create 402 carries no cap', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    createReplies = [];
    createCalls = 0;
    listAccess = freeSlotAccess;
    vi.stubGlobal('fetch', vi.fn(fakeServer));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the plan cap from the list when the server body has no limit field', async () => {
    createReplies = [
      () =>
        Promise.resolve(
          jsonResponse(402, {
            code: 'mindmap_limit',
            message: 'Mind map limit reached (25)',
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
    expect(createCalls).toBe(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('shows the free cap and Upgrade to a free user when the 402 body has no limit field', async () => {
    listAccess = freeAccess;
    createReplies = [
      () =>
        Promise.resolve(
          jsonResponse(402, {
            code: 'mindmap_limit',
            message: 'Mind map limit reached (3)',
          })
        ),
    ];
    render(createElement(MindmapList), { wrapper });

    await clickNewMap();

    expect(
      await screen.findByRole('heading', {
        name: "You've reached your limit of 3 mind maps",
      })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Upgrade' })).toHaveAttribute(
      'href',
      '/pricing/?source=mindmap-limit'
    );
    expect(createCalls).toBe(1);
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SharePopover } from './SharePopover';

const mockTrack = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

const activeShare = {
  token: 'test-token',
  upload_key: 'test.apkg',
  url: 'https://2anki.net/s/test-token',
  created_at: '2026-12-01T00:00:00Z',
  view_count: 0,
};

type FetchReply = Response | Error | Promise<Response>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function routeFetch(routes: Record<string, FetchReply[]>) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const queue = routes[key];
    const reply = queue?.length === 1 ? queue[0] : queue?.shift();
    if (reply == null) {
      return Promise.reject(new Error(`unexpected fetch ${key}`));
    }
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve(reply).then((r) => r.clone());
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: ReturnType<typeof routeFetch>, key: string) {
  return fetchMock.mock.calls.filter(
    ([url, init]) => `${init?.method ?? 'GET'} ${url}` === key
  ).length;
}

const LIST = 'GET /api/shares';
const CREATE = 'POST /api/shares';
const REVOKE = 'DELETE /api/shares/test-token';

function openPopover() {
  render(<SharePopover uploadKey="test.apkg" />);
  fireEvent.click(screen.getByRole('button', { name: 'Share' }));
}

async function findShareInput() {
  return (await screen.findByRole('textbox', {
    name: 'Share link',
  })) as HTMLInputElement;
}

function confirmStop() {
  fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
  fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SharePopover', () => {
  it('opens the popover on button click', async () => {
    routeFetch({ [LIST]: [json(200, [activeShare])] });

    openPopover();

    expect(
      await screen.findByRole('dialog', { name: 'Share this deck' })
    ).toBeInTheDocument();
  });

  it('shows the share URL when active share exists', async () => {
    routeFetch({ [LIST]: [json(200, [activeShare])] });

    openPopover();

    expect((await findShareInput()).value).toBe(activeShare.url);
  });

  it('does not create a share on open — only on explicit Create share link click', async () => {
    const fetchMock = routeFetch({
      [LIST]: [json(200, [])],
      [CREATE]: [
        json(201, { token: 'new-token', url: 'https://2anki.net/s/new-token' }),
      ],
    });

    openPopover();

    await screen.findByRole('button', { name: 'Create share link' });
    expect(callsTo(fetchMock, CREATE)).toBe(0);
    expect(mockTrack).not.toHaveBeenCalledWith('share_link_created');

    fireEvent.click(screen.getByRole('button', { name: 'Create share link' }));

    expect((await findShareInput()).value).toBe(
      'https://2anki.net/s/new-token'
    );
    expect(callsTo(fetchMock, CREATE)).toBe(1);
    expect(mockTrack).toHaveBeenCalledWith('share_link_created');
  });

  it('shows recovery copy and retries when create fails', async () => {
    routeFetch({
      [LIST]: [json(200, [])],
      [CREATE]: [
        json(500, {}),
        json(201, {
          token: 'retry-token',
          url: 'https://2anki.net/s/retry-token',
        }),
      ],
    });

    openPopover();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create share link' })
    );

    await screen.findByText("Couldn't create the link. Try again.");
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect((await findShareInput()).value).toBe(
      'https://2anki.net/s/retry-token'
    );
  });

  it('does not track share_link_created when reusing an active share', async () => {
    routeFetch({ [LIST]: [json(200, [activeShare])] });

    openPopover();

    await findShareInput();
    expect(mockTrack).not.toHaveBeenCalledWith('share_link_created');
  });

  it('shows stop-sharing confirmation on Stop sharing click', async () => {
    routeFetch({ [LIST]: [json(200, [activeShare])] });

    openPopover();
    await findShareInput();
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));

    expect(
      screen.getByText('Stop sharing this deck? The link will stop working.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Keep sharing' })
    ).toBeInTheDocument();
  });

  it('removes the link and closes the popover when stopping succeeds', async () => {
    const fetchMock = routeFetch({
      [LIST]: [json(200, [activeShare])],
      [REVOKE]: [new Response(null, { status: 204 })],
    });

    openPopover();
    await findShareInput();
    confirmStop();

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(callsTo(fetchMock, REVOKE)).toBe(1);
  });

  it('keeps the link shown as active and offers a retry when stopping fails', async () => {
    const fetchMock = routeFetch({
      [LIST]: [json(200, [activeShare])],
      [REVOKE]: [
        new Error('network down'),
        new Response(null, { status: 204 }),
      ],
    });

    openPopover();
    await findShareInput();
    confirmStop();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "Couldn't stop sharing. The link may still work. Try again."
    );
    expect((await findShareInput()).value).toBe(activeShare.url);
    const retry = screen.getByRole('button', { name: 'Try again' });
    await waitFor(() => expect(retry).toHaveFocus());

    fireEvent.click(retry);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(callsTo(fetchMock, REVOKE)).toBe(2);
  });

  it('returns to the active link when the user keeps sharing after a failed removal', async () => {
    const fetchMock = routeFetch({
      [LIST]: [json(200, [activeShare])],
      [REVOKE]: [json(500, {})],
    });

    openPopover();
    await findShareInput();
    confirmStop();
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'Keep sharing' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect((await findShareInput()).value).toBe(activeShare.url);
    expect(
      screen.getByRole('button', { name: 'Stop sharing' })
    ).toBeInTheDocument();
    expect(callsTo(fetchMock, REVOKE)).toBe(1);
  });

  it('sends one removal request when Stop sharing is clicked repeatedly', async () => {
    let resolveRevoke: (r: Response) => void = () => {};
    const pendingRevoke = new Promise<Response>((resolve) => {
      resolveRevoke = resolve;
    });
    const fetchMock = routeFetch({
      [LIST]: [json(200, [activeShare])],
      [REVOKE]: [pendingRevoke],
    });

    openPopover();
    await findShareInput();
    fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
    const confirm = screen.getByRole('button', { name: 'Stop sharing' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(confirm).toBeDisabled();
    expect(callsTo(fetchMock, REVOKE)).toBe(1);

    resolveRevoke(new Response(null, { status: 204 }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(callsTo(fetchMock, REVOKE)).toBe(1);
  });

  it('keeps the popover open while a removal is pending', async () => {
    let resolveRevoke: (r: Response) => void = () => {};
    const pendingRevoke = new Promise<Response>((resolve) => {
      resolveRevoke = resolve;
    });
    const fetchMock = routeFetch({
      [LIST]: [json(200, [activeShare])],
      [REVOKE]: [pendingRevoke],
    });

    openPopover();
    await findShareInput();
    confirmStop();
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop sharing' })).toBeDisabled();

    resolveRevoke(json(500, {}));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't stop sharing. The link may still work. Try again."
    );
    expect(callsTo(fetchMock, REVOKE)).toBe(1);
    expect(callsTo(fetchMock, LIST)).toBe(1);
  });

  it('shows the lookup failure message instead of Create when the status check fails', async () => {
    const fetchMock = routeFetch({ [LIST]: [json(500, {})] });

    openPopover();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't check whether this deck is shared. Try again."
    );
    expect(
      screen.queryByRole('button', { name: 'Create share link' })
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus()
    );
    expect(callsTo(fetchMock, CREATE)).toBe(0);
  });

  it('shows the lookup failure message when the status check cannot reach the server', async () => {
    routeFetch({ [LIST]: [new Error('network down')] });

    openPopover();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't check whether this deck is shared. Try again."
    );
    expect(
      screen.queryByRole('button', { name: 'Create share link' })
    ).not.toBeInTheDocument();
  });

  it('shows the lookup failure message when the session has expired', async () => {
    const fetchMock = routeFetch({
      [LIST]: [json(401, { message: 'Authentication required' })],
    });

    openPopover();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't check whether this deck is shared. Try again."
    );
    expect(
      screen.queryByRole('button', { name: 'Create share link' })
    ).not.toBeInTheDocument();
    expect(callsTo(fetchMock, CREATE)).toBe(0);
  });

  it('recovers when retrying a failed status check finds no link', async () => {
    routeFetch({ [LIST]: [json(503, {}), json(200, [])] });

    openPopover();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByRole('button', { name: 'Create share link' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the existing link as active when retrying a failed status check finds it', async () => {
    routeFetch({ [LIST]: [json(503, {}), json(200, [activeShare])] });

    openPopover();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect((await findShareInput()).value).toBe(activeShare.url);
    expect(
      screen.queryByRole('button', { name: 'Create share link' })
    ).not.toBeInTheDocument();
  });

  it('shows the link as active again when reopening after a failed removal', async () => {
    routeFetch({
      [LIST]: [json(200, [activeShare])],
      [REVOKE]: [json(500, {})],
    });

    openPopover();
    await findShareInput();
    confirmStop();
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));

    expect((await findShareInput()).value).toBe(activeShare.url);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Stop sharing' })
    ).toBeInTheDocument();
  });
});

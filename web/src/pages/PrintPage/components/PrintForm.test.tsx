import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import PrintForm from './PrintForm';
import { APKG_TOOL_MAX_BYTES } from '../../../lib/upload/uploadSizeLimits';
import {
  HELD_FILE_TTL_MS,
  memoryRecords,
  type HeldFileStore,
} from '../../../lib/upload/heldFile';
import { createHeldPrintFileStore } from './heldPrintFile';

const { localsHolder, trackMock, refetchMock } = vi.hoisted(() => ({
  localsHolder: {
    value: {
      data: {
        user: { id: 7 },
        locals: { patreon: false, subscriber: false },
        freePrintAvailable: true as boolean | null,
      },
    } as unknown,
  },
  trackMock: vi.fn(),
  refetchMock: vi.fn(),
}));

vi.mock('../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    refetch: refetchMock,
    ...(localsHolder.value as object),
  }),
}));

vi.mock('../../../lib/analytics/track', () => ({
  track: trackMock,
}));

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    clone() {
      return { json: async () => body };
    },
  } as unknown as Response;
}

const renderForm = () =>
  render(
    <MemoryRouter>
      <PrintForm />
    </MemoryRouter>
  );

const pickApkg = (name = 'deck.apkg') => {
  const file = new File(['fake'], name, { type: 'application/octet-stream' });
  const input = screen.getByLabelText(/Drop an Anki deck/i, {
    selector: 'input[type="file"]',
  }) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
};

function routeFetch(responses: {
  preview?: Response;
  download?: Response;
}): void {
  (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(
    (url: string) => {
      if (String(url).includes('/api/apkg/pdf/preview')) {
        return Promise.resolve(responses.preview ?? jsonResponse(500, {}));
      }
      return Promise.resolve(responses.download ?? jsonResponse(500, {}));
    }
  );
}

describe('PrintForm', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    trackMock.mockClear();
    localsHolder.value = {
      data: {
        user: { id: 7 },
        locals: { patreon: false, subscriber: false },
        freePrintAvailable: true,
      },
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test('previews the first cards and offers the free PDF download for a free user', async () => {
    routeFetch({
      preview: jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 42,
        previewedCards: 3,
      }),
    });

    renderForm();
    pickApkg();

    await waitFor(() => {
      expect(screen.getByText(/first 3 of 42 cards/i)).toBeInTheDocument();
    });
    expect(
      screen.getByRole('button', { name: /Download the full PDF/i })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Uses your 1 free PDF this month/i)
    ).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/apkg/pdf/preview',
      expect.objectContaining({ method: 'POST' })
    );
  });

  test('offers a fresh preview when the layout changes, then returns focus to the file picker on reset', async () => {
    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
    renderForm();
    pickApkg('Biology.apkg');
    await screen.findByText(/first 3 of 42 cards/i);

    fireEvent.change(screen.getByLabelText('Orientation'), {
      target: { value: 'landscape' },
    });
    expect(screen.queryByText(/first 3 of 42 cards/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Update preview' }));
    await screen.findByText(/first 3 of 42 cards/i);
    const requests = vi.mocked(globalThis.fetch).mock.calls;
    expect(requests).toHaveLength(2);
    const formData = requests[1][1]?.body as FormData;
    expect(formData.get('orientation')).toBe('landscape');
    expect((formData.get('file') as File).name).toBe('Biology.apkg');

    fireEvent.click(screen.getByRole('button', { name: 'Preview another' }));
    expect(screen.getByLabelText(/Drop an Anki deck/i)).toHaveFocus();
  });

  test('says to confirm the email when the pass is refused over an unproven plan', async () => {
    localsHolder.value = {
      data: {
        user: { id: 7 },
        locals: { patreon: false, subscriber: false },
        freePrintAvailable: false,
      },
    };
    routeFetch({
      preview: jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 42,
        previewedCards: 3,
      }),
      download: jsonResponse(409, {
        code: 'confirm_address',
        message: 'server copy',
        expiresAt: null,
      }),
    });

    renderForm();
    pickApkg();

    fireEvent.click(
      await screen.findByRole('button', { name: /Get a day pass/i })
    );

    expect(
      await screen.findByText(
        'A plan is already billed to this email. Confirm this email with a sign-in link, then try again.'
      )
    ).toBeInTheDocument();
  });

  test('fires print_preview_shown once with the deck counts', async () => {
    routeFetch({
      preview: jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 42,
        previewedCards: 3,
      }),
    });

    renderForm();
    pickApkg();

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('print_preview_shown', {
        totalCards: 42,
        previewedCards: 3,
        freePrintAvailable: true,
      });
    });
    expect(trackMock).toHaveBeenCalledTimes(1);
  });

  test('offers a day pass instead of the free PDF once the print is used', async () => {
    localsHolder.value = {
      data: {
        user: { id: 7 },
        locals: { patreon: false, subscriber: false },
        freePrintAvailable: false,
      },
    };
    routeFetch({
      preview: jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 10,
        previewedCards: 3,
      }),
    });

    renderForm();
    pickApkg();

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Get a day pass/i })
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole('link', { name: /See all plans/i })
    ).toHaveAttribute('href', '/pricing/');
    expect(
      screen.queryByRole('button', { name: /Download the full PDF/i })
    ).not.toBeInTheDocument();
  });

  test('shows a friendly corrupted message with no payment ask when preview reports an unreadable .apkg', async () => {
    routeFetch({
      preview: jsonResponse(400, {
        message: "Couldn't read this .apkg file. Export it again from Anki.",
      }),
    });

    renderForm();
    pickApkg();

    await waitFor(() => {
      expect(screen.getByText(/Couldn't read this file/i)).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: /Download the full PDF/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Get a day pass/i })
    ).not.toBeInTheDocument();
  });

  test('shows the empty-deck message with no payment ask for a 0-card deck', async () => {
    routeFetch({
      preview: jsonResponse(200, {
        image: null,
        totalCards: 0,
        previewedCards: 0,
      }),
    });

    renderForm();
    pickApkg();

    await waitFor(() => {
      expect(screen.getByText(/no cards to print/i)).toBeInTheDocument();
    });
    expect(
      screen.queryByRole('button', { name: /Download the full PDF/i })
    ).not.toBeInTheDocument();
  });

  test('keeps the card-limit message with an Upgrade link on the download step', async () => {
    routeFetch({
      preview: jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 1873,
        previewedCards: 3,
      }),
      download: jsonResponse(400, {
        message:
          'This deck has 1873 cards. PDF export supports up to 1000 cards.',
      }),
    });

    renderForm();
    pickApkg();

    const download = await screen.findByRole('button', {
      name: /Download the full PDF/i,
    });
    fireEvent.click(download);

    await waitFor(() => {
      expect(
        screen.getByText(/PDF export supports up to 1000 cards/)
      ).toBeInTheDocument();
    });
    expect(
      screen.getByRole('link', { name: /Upgrade for unlimited/i })
    ).toHaveAttribute('href', '/pricing/');
  });

  test('previews a dropped deck through the preview endpoint', async () => {
    routeFetch({
      preview: jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 5,
        previewedCards: 3,
      }),
    });

    renderForm();
    const zone = screen.getByText(/Drop an Anki deck/i).closest('label');
    expect(zone).not.toBeNull();
    const file = new File(['fake'], 'deck.apkg', {
      type: 'application/octet-stream',
    });

    fireEvent.drop(zone!, { dataTransfer: { files: [file] } });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/apkg/pdf/preview',
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  test('rejects a non-.apkg pick without calling the preview endpoint', async () => {
    renderForm();
    pickApkg('notes.pdf');

    await waitFor(() => {
      expect(
        screen.getByText(/works with Anki deck files/i)
      ).toBeInTheDocument();
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  const deckOfSize = (size: number) => {
    const file = new File(['fake'], 'deck.apkg', {
      type: 'application/octet-stream',
    });
    Object.defineProperty(file, 'size', { value: size });
    return file;
  };

  const TOO_LARGE_TO_PRINT = /This deck is too large to print\./;

  test('says a picked deck over the upload limit is too large without sending it', async () => {
    renderForm();
    const input = screen.getByLabelText(/Drop an Anki deck/i, {
      selector: 'input[type="file"]',
    }) as HTMLInputElement;

    fireEvent.change(input, {
      target: { files: [deckOfSize(APKG_TOOL_MAX_BYTES + 1)] },
    });

    expect(await screen.findByText(TOO_LARGE_TO_PRINT)).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('says a dropped deck over the upload limit is too large without sending it', async () => {
    renderForm();
    const zone = screen.getByText(/Drop an Anki deck/i).closest('label');

    fireEvent.drop(zone!, {
      dataTransfer: { files: [deckOfSize(APKG_TOOL_MAX_BYTES + 1)] },
    });

    expect(await screen.findByText(TOO_LARGE_TO_PRINT)).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('previews a deck exactly at the upload limit', async () => {
    routeFetch({
      preview: jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 5,
        previewedCards: 3,
      }),
    });
    renderForm();
    const input = screen.getByLabelText(/Drop an Anki deck/i, {
      selector: 'input[type="file"]',
    }) as HTMLInputElement;

    fireEvent.change(input, {
      target: { files: [deckOfSize(APKG_TOOL_MAX_BYTES)] },
    });

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        '/api/apkg/pdf/preview',
        expect.objectContaining({ method: 'POST' })
      );
    });
    expect(screen.queryByText(TOO_LARGE_TO_PRINT)).toBeNull();
  });
});

describe('PrintForm with decks that arrive in a zip', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    localsHolder.value = {
      data: {
        user: { id: 7 },
        locals: { patreon: false, subscriber: false },
        freePrintAvailable: true,
      },
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('asks which deck to print and previews the one picked', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(409, {
          code: 'choose_deck',
          decks: ['a/Biology.apkg', 'b/Chemistry.apkg'],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          image: 'data:image/png;base64,AAA',
          totalCards: 3,
          previewedCards: 3,
        })
      );
    renderForm();

    pickApkg('decks.zip');
    fireEvent.click(await screen.findByLabelText('Chemistry'));
    fireEvent.click(screen.getByRole('button', { name: 'Print this deck' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const body = fetchMock.mock.calls[1][1].body as FormData;
    expect(body.get('deck_entry')).toBe('b/Chemistry.apkg');
  });

  test('takes a zip of notes to the upload page with the same file', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      jsonResponse(422, { code: 'not_a_deck' })
    );
    let handedOff: unknown = null;
    function UploadProbe() {
      handedOff = (useLocation().state as { handoffFile?: File } | null)
        ?.handoffFile;
      return <p>upload page</p>;
    }
    render(
      <MemoryRouter initialEntries={['/print']}>
        <Routes>
          <Route path="/print" element={<PrintForm />} />
          <Route path="/upload" element={<UploadProbe />} />
        </Routes>
      </MemoryRouter>
    );

    pickApkg('notes.zip');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Make a deck from it' })
    );

    expect(await screen.findByText('upload page')).toBeInTheDocument();
    expect((handedOff as File).name).toBe('notes.zip');
  });

  test('starts the preview for a deck handed over from the upload page', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        image: 'data:image/png;base64,AAA',
        totalCards: 1,
        previewedCards: 1,
      })
    );
    const file = new File(['deck'], 'Biology.zip');
    let latestState: unknown = 'unset';
    function StateProbe() {
      latestState = useLocation().state;
      return null;
    }
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/print', state: { handoffFile: file } }]}
      >
        <PrintForm />
        <StateProbe />
      </MemoryRouter>
    );

    await waitFor(() => expect(latestState).toBeNull());
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/apkg/pdf/preview',
        expect.objectContaining({ method: 'POST' })
      )
    );
    const body = fetchMock.mock.calls[0][1].body as FormData;
    expect((body.get('file') as File).name).toBe('Biology.zip');
  });
});

function htmlResponse(status: number): Response {
  const notJson = async () => {
    throw new SyntaxError('Unexpected token <');
  };
  return {
    ok: false,
    status,
    json: notJson,
    clone() {
      return { json: notJson };
    },
  } as unknown as Response;
}

const SIGNED_OUT = {
  data: {
    user: { id: undefined },
    locals: {},
    freePrintAvailable: null,
  },
  isLoading: false,
  isError: false,
};

const SIGNED_IN = {
  data: {
    user: { id: 7 },
    locals: { patreon: false, subscriber: false },
    freePrintAvailable: true,
  },
  isLoading: false,
  isError: false,
};

const LOADING = { data: undefined, isLoading: true, isError: false };

const PREVIEW_OK = {
  image: 'data:image/png;base64,AAA',
  totalCards: 42,
  previewedCards: 3,
};

const SIGN_IN_HEADING = 'Log in to preview and print this deck';

async function expectSignInPanelReturningToPrint(): Promise<void> {
  expect(
    await screen.findByRole('heading', { name: SIGN_IN_HEADING })
  ).toBeInTheDocument();
  expect(
    screen.getByRole('link', { name: 'Create a free account' })
  ).toHaveAttribute('href', '/register?redirect=/print');
  expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute(
    'href',
    '/login?redirect=/print'
  );
}

function previewCalls(): unknown[] {
  return (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
    ([url]) => String(url).includes('/api/apkg/pdf/preview')
  );
}

function renderRerenderableForm() {
  const view = renderForm();
  return () =>
    view.rerender(
      <MemoryRouter>
        <PrintForm />
      </MemoryRouter>
    );
}

describe('PrintForm before sending a deck', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('asks a signed-out visitor to sign in and sends nothing', async () => {
    localsHolder.value = SIGNED_OUT;
    renderForm();

    pickApkg('Biology.apkg');

    expect(
      await screen.findByRole('heading', { name: SIGN_IN_HEADING })
    ).toBeInTheDocument();
    expect(screen.getByText('Biology.apkg')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Create a free account' })
    ).toHaveAttribute('href', '/register?redirect=/print');
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute(
      'href',
      '/login?redirect=/print'
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('takes a signed-out visitor back to the drop zone on Cancel', async () => {
    localsHolder.value = SIGNED_OUT;
    renderForm();

    pickApkg();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(
      screen.getByLabelText(/Drop an Anki deck/i, {
        selector: 'input[type="file"]',
      })
    ).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('waits for the session before sending the deck of a signed-in user', async () => {
    localsHolder.value = LOADING;
    const rerender = renderRerenderableForm();

    pickApkg();
    expect(await screen.findByText('Making your preview')).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();

    localsHolder.value = SIGNED_IN;
    rerender();

    await waitFor(() => expect(previewCalls()).toHaveLength(1));
  });

  test('shows the sign-in prompt once a loading session turns out signed out', async () => {
    localsHolder.value = LOADING;
    const rerender = renderRerenderableForm();

    pickApkg();
    localsHolder.value = SIGNED_OUT;
    rerender();

    expect(
      await screen.findByRole('heading', { name: SIGN_IN_HEADING })
    ).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('sends the deck and lets the server decide when the session could not be read', async () => {
    localsHolder.value = { data: undefined, isLoading: false, isError: true };
    renderForm();

    pickApkg();

    await waitFor(() => expect(previewCalls()).toHaveLength(1));
  });

  test('previews the chosen deck once the visitor signs in with the prompt open', async () => {
    localsHolder.value = SIGNED_OUT;
    const rerender = renderRerenderableForm();

    pickApkg('Biology.apkg');
    await screen.findByRole('heading', { name: SIGN_IN_HEADING });
    localsHolder.value = SIGNED_IN;
    rerender();

    expect(await screen.findByText(/first 3 of 42 cards/i)).toBeInTheDocument();
    expect(previewCalls()).toHaveLength(1);
  });

  test('sends the deck at once for a signed-in user', async () => {
    localsHolder.value = SIGNED_IN;
    renderForm();

    pickApkg();

    await waitFor(() => expect(previewCalls()).toHaveLength(1));
  });
});

describe('PrintForm preview failures', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    localsHolder.value = SIGNED_IN;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('asks to sign in again when the session ends before the preview', async () => {
    routeFetch({
      preview: jsonResponse(401, { message: 'Authentication required' }),
    });
    renderForm();

    pickApkg();

    await expectSignInPanelReturningToPrint();
  });

  test.each([
    [
      'a deck over the size limit',
      jsonResponse(413, {
        message: 'This Anki package is too large to process.',
      }),
      'This deck is too large to print. Split it into smaller decks in Anki and try again.',
    ],
    [
      'too many previews from this user',
      jsonResponse(429, {
        message: 'Too many preview requests. Try again in a minute.',
      }),
      'Too many previews at once. Try again in a moment.',
    ],
    [
      'too many previews on the server',
      jsonResponse(503, {
        message:
          'Too many previews are rendering right now. Try again in a moment.',
      }),
      'Too many previews at once. Try again in a moment.',
    ],
    [
      'an invalid deck',
      jsonResponse(400, {
        message: "Couldn't read this .apkg file. Export it again from Anki.",
      }),
      "Couldn't read this file. Make sure it's a valid Anki deck (.apkg) and try again.",
    ],
    [
      'a render that took too long',
      jsonResponse(400, {
        message: 'This deck took too long to render. Try a smaller deck.',
      }),
      'Something went wrong while generating the PDF. Try again.',
    ],
    [
      'a renderer lost before the deck loaded',
      jsonResponse(400, {
        message:
          'Printing stopped on our end before your deck loaded. Try again in a moment.',
        code: 'renderer_lost',
      }),
      'Printing stopped on our end before your deck loaded. Try again in a moment.',
    ],
    [
      'a refused origin',
      htmlResponse(403),
      'Something went wrong while generating the PDF. Try again.',
    ],
    [
      'a proxy that cut the upload off',
      htmlResponse(400),
      "Couldn't reach 2anki. Check your connection and try again.",
    ],
    [
      'an upload that timed out',
      htmlResponse(408),
      "Couldn't reach 2anki. Check your connection and try again.",
    ],
    [
      'a proxy error',
      htmlResponse(502),
      'Something broke on our end while making the preview. Try again in a moment.',
    ],
    [
      'a server error',
      jsonResponse(500, { message: 'Preview failed.' }),
      'Something broke on our end while making the preview. Try again in a moment.',
    ],
  ])('says what happened for %s', async (_case, response, message) => {
    routeFetch({ preview: response });
    renderForm();

    pickApkg();

    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  test('says the connection failed when the request never reached the server', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(
      new TypeError('Failed to fetch')
    );
    renderForm();

    pickApkg();

    expect(
      await screen.findByText(
        "Couldn't reach 2anki. Check your connection and try again."
      )
    ).toBeInTheDocument();
  });

  test.each([
    ['a dropped connection', null],
    ['too many previews', 503],
    ['a proxy error', 502],
    ['a refused origin', 403],
  ])('retries the same deck after %s', async (_case, status) => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    if (status == null) {
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    } else {
      fetchMock.mockResolvedValueOnce(htmlResponse(status));
    }
    fetchMock.mockResolvedValueOnce(jsonResponse(200, PREVIEW_OK));
    renderForm();

    pickApkg('Biology.apkg');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText(/first 3 of 42 cards/i)).toBeInTheDocument();
    const retried = fetchMock.mock.calls[1][1].body as FormData;
    expect((retried.get('file') as File).name).toBe('Biology.apkg');
  });

  test('offers a retry when the renderer was lost before the deck loaded', async () => {
    routeFetch({
      preview: jsonResponse(400, {
        message: 'Server copy the page does not show.',
        code: 'renderer_lost',
      }),
    });
    renderForm();

    pickApkg();

    await screen.findByText(/Printing stopped on our end/i);
    expect(
      screen.getByRole('button', { name: 'Try again' })
    ).toBeInTheDocument();
  });

  test('offers no retry for an invalid deck', async () => {
    routeFetch({
      preview: jsonResponse(400, {
        message: "Couldn't read this .apkg file. Export it again from Anki.",
      }),
    });
    renderForm();

    pickApkg();

    await screen.findByText(/Couldn't read this file/i);
    expect(
      screen.queryByRole('button', { name: 'Try again' })
    ).not.toBeInTheDocument();
  });
});

describe('PrintForm download failures', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    localsHolder.value = SIGNED_IN;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('asks to sign in again when the session ends before the download', async () => {
    routeFetch({
      preview: jsonResponse(200, PREVIEW_OK),
      download: jsonResponse(401, { message: 'Authentication required' }),
    });
    renderForm();

    pickApkg();
    fireEvent.click(
      await screen.findByRole('button', { name: /Download the full PDF/i })
    );

    await expectSignInPanelReturningToPrint();
  });

  test('says the free PDF is used and offers the pass when the quota is reached', async () => {
    routeFetch({
      preview: jsonResponse(200, PREVIEW_OK),
      download: jsonResponse(402, {
        message: 'Your free PDF for this month has been used.',
      }),
    });
    renderForm();

    pickApkg();
    fireEvent.click(
      await screen.findByRole('button', { name: /Download the full PDF/i })
    );

    expect(
      await screen.findByText('Your free PDF for this month has been used.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Get a day pass/i })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Previewing is free. Your free PDF for this month is used. Get a day pass or a plan to print the whole deck.'
      )
    ).toBeInTheDocument();
  });

  test.each([
    [
      'a renderer lost before the deck loaded',
      {
        message: 'Server copy the page does not show.',
        code: 'renderer_lost',
      },
      'Printing stopped on our end before your deck loaded. Try again in a moment.',
    ],
    [
      'a deck too big to print',
      {
        message:
          'This deck is too big to print in one go. Split it into smaller decks in Anki and print them one at a time.',
      },
      'This deck is too big to print in one go. Split it into smaller decks in Anki and print them one at a time.',
    ],
  ])('says what happened for %s', async (_case, body, message) => {
    routeFetch({
      preview: jsonResponse(200, PREVIEW_OK),
      download: jsonResponse(400, body),
    });
    renderForm();

    pickApkg();
    fireEvent.click(
      await screen.findByRole('button', { name: /Download the full PDF/i })
    );

    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  test('reloads the session when the quota is reached so the page status line updates', async () => {
    refetchMock.mockClear();
    routeFetch({
      preview: jsonResponse(200, PREVIEW_OK),
      download: jsonResponse(402, {
        message: 'Your free PDF for this month has been used.',
      }),
    });
    renderForm();

    pickApkg();
    fireEvent.click(
      await screen.findByRole('button', { name: /Download the full PDF/i })
    );

    await waitFor(() => expect(refetchMock).toHaveBeenCalledTimes(1));
  });
});

function signInShownCalls(): unknown[] {
  return trackMock.mock.calls.filter(
    ([event]) => event === 'print_sign_in_shown'
  );
}

describe('PrintForm sign-in panel', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    trackMock.mockClear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('records one signed_out showing per panel, with no file name', async () => {
    localsHolder.value = SIGNED_OUT;
    renderForm();

    pickApkg('Biology.apkg');
    await screen.findByRole('heading', { name: SIGN_IN_HEADING });
    expect(signInShownCalls()).toEqual([
      ['print_sign_in_shown', { reason: 'signed_out' }],
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    pickApkg('Biology.apkg');
    await screen.findByRole('heading', { name: SIGN_IN_HEADING });

    expect(signInShownCalls()).toEqual([
      ['print_sign_in_shown', { reason: 'signed_out' }],
      ['print_sign_in_shown', { reason: 'signed_out' }],
    ]);
  });

  test('records one signed_out showing when a loading session turns out signed out', async () => {
    localsHolder.value = LOADING;
    const rerender = renderRerenderableForm();

    pickApkg();
    localsHolder.value = SIGNED_OUT;
    rerender();
    await screen.findByRole('heading', { name: SIGN_IN_HEADING });
    rerender();

    expect(signInShownCalls()).toEqual([
      ['print_sign_in_shown', { reason: 'signed_out' }],
    ]);
  });

  test.each([
    [
      'the preview',
      { preview: jsonResponse(401, { message: 'Authentication required' }) },
      false,
    ],
    [
      'the download',
      {
        preview: jsonResponse(200, PREVIEW_OK),
        download: jsonResponse(401, { message: 'Authentication required' }),
      },
      true,
    ],
  ])(
    'records one session_ended showing when the session ends before %s',
    async (_step, responses, clickDownload) => {
      localsHolder.value = SIGNED_IN;
      routeFetch(responses);
      renderForm();

      pickApkg('Biology.apkg');
      if (clickDownload) {
        fireEvent.click(
          await screen.findByRole('button', { name: /Download the full PDF/i })
        );
      }
      await screen.findByRole('heading', { name: SIGN_IN_HEADING });

      expect(signInShownCalls()).toEqual([
        ['print_sign_in_shown', { reason: 'session_ended' }],
      ]);
    }
  );

  test('moves focus to the panel heading and back to the drop zone on Cancel', async () => {
    localsHolder.value = SIGNED_OUT;
    renderForm();

    pickApkg();
    const heading = await screen.findByRole('heading', {
      name: SIGN_IN_HEADING,
    });
    await waitFor(() => expect(heading).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(
        screen.getByLabelText(/Drop an Anki deck/i, {
          selector: 'input[type="file"]',
        })
      ).toHaveFocus()
    );
  });
});

type GtagGlobal = { gtag?: ReturnType<typeof vi.fn> };

function gtagEventNames(): unknown[] {
  const gtag = (globalThis as GtagGlobal).gtag;
  return (gtag?.mock.calls ?? []).map(([, name]) => name);
}

function pdfResponse(): Response {
  return {
    ok: true,
    status: 200,
    blob: async () => new Blob(['%PDF'], { type: 'application/pdf' }),
  } as unknown as Response;
}

describe('PrintForm Google Analytics events', () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = globalThis.URL.createObjectURL;
  const originalRevokeObjectURL = globalThis.URL.revokeObjectURL;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:pdf');
    globalThis.URL.revokeObjectURL = vi.fn();
    (globalThis as GtagGlobal).gtag = vi.fn();
    localsHolder.value = SIGNED_IN;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.URL.createObjectURL = originalCreateObjectURL;
    globalThis.URL.revokeObjectURL = originalRevokeObjectURL;
    delete (globalThis as GtagGlobal).gtag;
  });

  test('sends print_started when a deck is picked and print_downloaded when the PDF arrives', async () => {
    routeFetch({
      preview: jsonResponse(200, PREVIEW_OK),
      download: pdfResponse(),
    });
    renderForm();

    pickApkg();
    expect(gtagEventNames()).toEqual(['print_started']);

    fireEvent.click(
      await screen.findByRole('button', { name: /Download the full PDF/i })
    );

    await waitFor(() =>
      expect(gtagEventNames()).toEqual(['print_started', 'print_downloaded'])
    );
  });

  test.each([
    [200, 'Print another deck'],
    [402, 'Preview another'],
  ] as const)(
    'keeps the free PDF used across a reset and remount while the session refresh is pending after %i',
    async (status, action) => {
      refetchMock.mockClear();
      refetchMock.mockReturnValueOnce(new Promise(() => {}));
      routeFetch({
        preview: jsonResponse(200, PREVIEW_OK),
        download: status === 200 ? pdfResponse() : jsonResponse(402, {}),
      });
      const client = new QueryClient();
      const mount = () =>
        render(
          <QueryClientProvider client={client}>
            <MemoryRouter>
              <PrintForm />
            </MemoryRouter>
          </QueryClientProvider>
        );
      const view = mount();
      expect(
        screen.getByText('1 free PDF available this month.')
      ).toBeVisible();

      pickApkg();
      fireEvent.click(
        await screen.findByRole('button', { name: /Download the full PDF/i })
      );
      if (status === 402)
        await screen.findByRole('button', { name: /Get a day pass/i });
      fireEvent.click(await screen.findByRole('button', { name: action }));
      expect(refetchMock).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText('Your free PDF for this month has been used.')
      ).toBeVisible();
      expect(
        screen.queryByText('1 free PDF available this month.')
      ).not.toBeInTheDocument();

      view.unmount();
      mount();
      expect(
        screen.getByText('Your free PDF for this month has been used.')
      ).toBeVisible();
      pickApkg('Next.apkg');
      expect(
        await screen.findByRole('button', { name: /Get a day pass/i })
      ).toBeVisible();
      expect(
        screen.queryByRole('button', { name: /Download the full PDF/i })
      ).not.toBeInTheDocument();
      expect(trackMock).toHaveBeenLastCalledWith(
        'print_preview_shown',
        expect.objectContaining({ freePrintAvailable: false })
      );
    }
  );

  test('scopes the spent PDF to the account and UTC month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-31T23:59:00Z'));
      routeFetch({
        preview: jsonResponse(200, PREVIEW_OK),
        download: pdfResponse(),
      });
      const rerender = renderRerenderableForm();
      pickApkg();
      fireEvent.click(
        await screen.findByRole('button', { name: /Download the full PDF/i })
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Print another deck' })
      );
      expect(
        screen.getByText('Your free PDF for this month has been used.')
      ).toBeVisible();

      localsHolder.value = {
        ...SIGNED_IN,
        data: { ...SIGNED_IN.data, user: { id: 8 } },
      };
      rerender();
      expect(
        screen.getByText('1 free PDF available this month.')
      ).toBeVisible();

      localsHolder.value = SIGNED_IN;
      vi.setSystemTime(new Date('2026-11-01T00:01:00Z'));
      rerender();
      expect(
        screen.getByText('1 free PDF available this month.')
      ).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  test('sends print_started for a signed-out visitor before the sign-in step', async () => {
    localsHolder.value = SIGNED_OUT;
    renderForm();

    pickApkg();

    await screen.findByRole('heading', { name: SIGN_IN_HEADING });
    expect(gtagEventNames()).toEqual(['print_started']);
  });

  test('does not send print_downloaded when the free PDF is already used', async () => {
    routeFetch({
      preview: jsonResponse(200, PREVIEW_OK),
      download: jsonResponse(402, {
        message: 'Your free PDF for this month has been used.',
      }),
    });
    renderForm();

    pickApkg();
    fireEvent.click(
      await screen.findByRole('button', { name: /Download the full PDF/i })
    );

    await screen.findByText('Your free PDF for this month has been used.');
    expect(gtagEventNames()).toEqual(['print_started']);
  });

  test('sends nothing when the picked file is not a deck', () => {
    renderForm();

    pickApkg('notes.txt');

    expect(gtagEventNames()).toEqual([]);
  });

  test('sends print_started for a dropped deck', async () => {
    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
    renderForm();
    const zone = screen.getByText(/Drop an Anki deck/i).closest('label');

    fireEvent.drop(zone!, {
      dataTransfer: { files: [new File(['fake'], 'deck.apkg')] },
    });

    await screen.findByText(/first 3 of 42 cards/i);
    expect(gtagEventNames()).toEqual(['print_started']);
  });

  test('sends print_started for a deck handed over from the upload page', async () => {
    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/print',
            state: { handoffFile: new File(['deck'], 'Biology.apkg') },
          },
        ]}
      >
        <PrintForm />
      </MemoryRouter>
    );

    await screen.findByText(/first 3 of 42 cards/i);
    expect(gtagEventNames()).toEqual(['print_started']);
  });

  test('sends print_started and no print_downloaded when the server refuses a zip as not a deck', async () => {
    routeFetch({ preview: jsonResponse(422, { code: 'not_a_deck' }) });
    renderForm();

    pickApkg('notes.zip');

    await screen.findByRole('button', { name: 'Make a deck from it' });
    expect(gtagEventNames()).toEqual(['print_started']);
  });

  test('sends print_started once when a zip asks which deck to print', async () => {
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(409, {
          code: 'choose_deck',
          decks: ['a/Biology.apkg', 'b/Chemistry.apkg'],
        })
      )
      .mockResolvedValueOnce(jsonResponse(200, PREVIEW_OK));
    renderForm();

    pickApkg('decks.zip');
    fireEvent.click(await screen.findByLabelText('Chemistry'));
    fireEvent.click(screen.getByRole('button', { name: 'Print this deck' }));

    await screen.findByText(/first 3 of 42 cards/i);
    expect(gtagEventNames()).toEqual(['print_started']);
  });

  test('does not send print_started again when the preview is updated', async () => {
    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
    renderForm();

    pickApkg();
    await screen.findByText(/first 3 of 42 cards/i);
    fireEvent.change(screen.getByLabelText('Paper size'), {
      target: { value: 'Letter' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update preview' }));

    await waitFor(() => expect(previewCalls()).toHaveLength(2));
    expect(gtagEventNames()).toEqual(['print_started']);
  });

  test('does not send print_started again when the visitor signs in and the preview runs', async () => {
    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
    localsHolder.value = SIGNED_OUT;
    const rerender = renderRerenderableForm();

    pickApkg();
    await screen.findByRole('heading', { name: SIGN_IN_HEADING });
    localsHolder.value = SIGNED_IN;
    rerender();

    await screen.findByText(/first 3 of 42 cards/i);
    expect(gtagEventNames()).toEqual(['print_started']);
  });
});

const KEPT_LINE =
  "This deck stays on this device for 1 hour while you log in, and its preview starts when you're back.";
const NOT_KEPT_LINE =
  "This browser can't keep the deck while you log in. Add it again here afterwards.";

const PAYING = {
  ...SIGNED_IN,
  data: {
    ...SIGNED_IN.data,
    locals: { patreon: false, subscriber: true },
    freePrintAvailable: null,
  },
};

function previewedFileNames(): string[] {
  return previewCalls().map((call) => {
    const body = (call as [string, RequestInit])[1].body as FormData;
    return (body.get('file') as File).name;
  });
}

function renderWithHeldDeck(heldFile: HeldFileStore) {
  const view = render(
    <MemoryRouter>
      <PrintForm heldFile={heldFile} />
    </MemoryRouter>
  );
  return () =>
    view.rerender(
      <MemoryRouter>
        <PrintForm heldFile={heldFile} />
      </MemoryRouter>
    );
}

describe('PrintForm keeps the deck through sign-in', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
    trackMock.mockClear();
    sessionStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('keeps the picked deck on this device while a signed-out visitor logs in, and sends nothing', async () => {
    localsHolder.value = SIGNED_OUT;
    const heldFile = createHeldPrintFileStore(memoryRecords(true));
    renderWithHeldDeck(heldFile);

    pickApkg('Biology.apkg');

    expect(await screen.findByText(KEPT_LINE, { exact: false })).toBeVisible();
    expect((await heldFile.take())?.map((file) => file.name)).toEqual([
      'Biology.apkg',
    ]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('says to add the deck again when this browser cannot keep it', async () => {
    localsHolder.value = SIGNED_OUT;
    renderWithHeldDeck(createHeldPrintFileStore(memoryRecords(false)));

    pickApkg('Biology.apkg');

    expect(
      await screen.findByText(NOT_KEPT_LINE, { exact: false })
    ).toBeVisible();
  });

  test.each([
    ['a free account', SIGNED_IN],
    ['a paying account', PAYING],
  ])(
    'previews the held deck when the visitor comes back signed in to %s, without picking it again',
    async (_who, locals) => {
      const records = memoryRecords(true);
      const heldFile = createHeldPrintFileStore(records);
      await heldFile.save([new File(['deck'], 'Biology.apkg')]);
      localsHolder.value = locals;

      renderWithHeldDeck(heldFile);

      expect(
        await screen.findByText(/first 3 of 42 cards/i)
      ).toBeInTheDocument();
      expect(previewedFileNames()).toEqual(['Biology.apkg']);
      expect(trackMock).toHaveBeenCalledWith('print_held_deck_returned');
      expect(await records.get()).toBeNull();
    }
  );

  test('leaves the held deck alone for a visitor who is still signed out', async () => {
    const heldFile = createHeldPrintFileStore(memoryRecords(true));
    await heldFile.save([new File(['deck'], 'Biology.apkg')]);
    localsHolder.value = SIGNED_OUT;

    renderWithHeldDeck(heldFile);

    expect(
      screen.getByLabelText(/Drop an Anki deck/i, {
        selector: 'input[type="file"]',
      })
    ).toBeInTheDocument();
    await waitFor(async () =>
      expect((await heldFile.take())?.map((file) => file.name)).toEqual([
        'Biology.apkg',
      ])
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('drops a deck held for more than an hour and shows the drop zone', async () => {
    let now = 0;
    const records = memoryRecords(true);
    const heldFile = createHeldPrintFileStore(records, () => now);
    await heldFile.save([new File(['deck'], 'Biology.apkg')]);
    now = HELD_FILE_TTL_MS + 1;
    localsHolder.value = SIGNED_IN;

    renderWithHeldDeck(heldFile);

    await waitFor(async () => expect(await records.get()).toBeNull());
    expect(
      screen.getByLabelText(/Drop an Anki deck/i, {
        selector: 'input[type="file"]',
      })
    ).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('forgets the held deck when the visitor cancels', async () => {
    localsHolder.value = SIGNED_OUT;
    const records = memoryRecords(true);
    renderWithHeldDeck(createHeldPrintFileStore(records));

    pickApkg('Biology.apkg');
    await screen.findByText(KEPT_LINE, { exact: false });
    expect(await records.get()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(async () => expect(await records.get()).toBeNull());
  });

  test('keeps the deck when the session ends before the preview', async () => {
    localsHolder.value = SIGNED_IN;
    routeFetch({
      preview: jsonResponse(401, { message: 'Authentication required' }),
    });
    const heldFile = createHeldPrintFileStore(memoryRecords(true));
    renderWithHeldDeck(heldFile);

    pickApkg('Biology.apkg');

    expect(await screen.findByText(KEPT_LINE, { exact: false })).toBeVisible();
    expect((await heldFile.take(7))?.map((file) => file.name)).toEqual([
      'Biology.apkg',
    ]);
  });

  test('never hands a deck held when one account was signed out to another account', async () => {
    localsHolder.value = SIGNED_IN;
    routeFetch({
      preview: jsonResponse(401, { message: 'Authentication required' }),
    });
    const records = memoryRecords(true);
    const heldFile = createHeldPrintFileStore(records);
    renderWithHeldDeck(heldFile);
    pickApkg('Biology.apkg');
    await screen.findByText(KEPT_LINE, { exact: false });
    cleanup();

    routeFetch({ preview: jsonResponse(200, PREVIEW_OK) });
    localsHolder.value = {
      ...SIGNED_IN,
      data: { ...SIGNED_IN.data, user: { id: 8 } },
    };
    renderWithHeldDeck(heldFile);

    await waitFor(async () => expect(await records.get()).toBeNull());
    expect(
      await screen.findByText('Drop an Anki deck (.apkg) here')
    ).toBeVisible();
    expect(trackMock).not.toHaveBeenCalledWith('print_held_deck_returned');
    expect(previewedFileNames()).toEqual(['Biology.apkg']);
  });

  test('previews once and clears the held deck when the visitor signs in with the prompt open', async () => {
    localsHolder.value = SIGNED_OUT;
    const records = memoryRecords(true);
    const rerender = renderWithHeldDeck(createHeldPrintFileStore(records));

    pickApkg('Biology.apkg');
    await screen.findByText(KEPT_LINE, { exact: false });
    expect(await records.get()).not.toBeNull();
    localsHolder.value = SIGNED_IN;
    rerender();

    expect(await screen.findByText(/first 3 of 42 cards/i)).toBeInTheDocument();
    await waitFor(async () => expect(await records.get()).toBeNull());
    expect(previewCalls()).toHaveLength(1);
  });

  test('prints the deck handed over from the upload page, not an older held one', async () => {
    const records = memoryRecords(true);
    const heldFile = createHeldPrintFileStore(records);
    await heldFile.save([new File(['deck'], 'Older.apkg')]);
    localsHolder.value = SIGNED_IN;

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/print',
            state: { handoffFile: new File(['deck'], 'Biology.apkg') },
          },
        ]}
      >
        <PrintForm heldFile={heldFile} />
      </MemoryRouter>
    );

    await screen.findByText(/first 3 of 42 cards/i);
    await waitFor(async () => expect(await records.get()).toBeNull());
    expect(previewedFileNames()).toEqual(['Biology.apkg']);
  });
});

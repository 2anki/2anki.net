import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MemoryRouter } from 'react-router-dom';
import ApkgCsvExportForm from './ApkgCsvExportForm';
import { APKG_TOOL_MAX_BYTES } from '../../lib/upload/uploadSizeLimits';

const mockTrack = vi.fn();

vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

function makeApkgFile(name = 'deck.apkg'): File {
  return new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], name, {
    type: 'application/octet-stream',
  });
}

describe('ApkgCsvExportForm', () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock');
  });

  afterEach(() => {
    mockTrack.mockClear();
    vi.restoreAllMocks();
  });

  it('disables submit until the user picks a file', () => {
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const button = screen.getByRole('button', { name: /Export to CSV/i });
    expect(button).toBeDisabled();
  });

  it('rejects a non-.apkg file with an inline error and never calls fetch', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    const file = new File(['x'], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/isn’t an \.apkg/i);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends a deck exactly at the upload limit', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 500 }));
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    const deck = makeApkgFile();
    Object.defineProperty(deck, 'size', { value: APKG_TOOL_MAX_BYTES });
    fireEvent.change(input, { target: { files: [deck] } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/apkg/csv');
  });

  it('does not send a deck one byte over the upload limit and says why', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    const deck = makeApkgFile();
    Object.defineProperty(deck, 'size', { value: APKG_TOOL_MAX_BYTES + 1 });
    fireEvent.change(input, { target: { files: [deck] } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'This file is over the 100 MB upload limit.'
      );
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts the file to /api/apkg/csv and shows the note count on success', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Model,Front,Back,Tags\r\nBasic,Q,A,\r\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition':
            'attachment; filename="deck.csv"; filename*=UTF-8\'\'deck.csv',
          'X-Card-Count': '42',
        },
      })
    );
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [makeApkgFile('Pharmacology.apkg')] },
    });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => {
      expect(screen.getByText(/Exported 42 notes/i)).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/apkg/csv');
    expect((init as RequestInit).method).toBe('post');
    expect((init as RequestInit).body).toBeInstanceOf(FormData);
    expect(mockTrack).toHaveBeenCalledWith('apkg_csv_exported', {
      noteCount: 42,
    });
  });

  it('does not track an export when the server returns an error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 401 })
    );
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeApkgFile()] } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(mockTrack).not.toHaveBeenCalled();
  });

  it('surfaces the server error message on failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          message:
            '250 notes — over the free limit of 100. Upgrade for no monthly cap.',
        }),
        { status: 402, headers: { 'Content-Type': 'application/json' } }
      )
    );
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeApkgFile()] } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /over the free limit of 100/i
      );
    });
  });

  // Replaces a test that asserted a 401 sign-in prompt. Anonymous visitors are
  // no longer blocked at the route, so a 401 is not the shape this form sees;
  // the real contract is the 402 note-cap gate below.
  it('shows the note cap as a neutral gate, not an error alert', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          message:
            'This deck has 340 notes. Without an account you can export 21.',
          note_count: 340,
          note_limit: 21,
          requires_account: true,
        }),
        { status: 402, headers: { 'Content-Type': 'application/json' } }
      )
    );
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeApkgFile()] } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/340 notes/);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('link', { name: /Sign in to export/i })
    ).toHaveAttribute('href', '/login?redirect=/convert/apkg-to-csv');
  });

  it('offers only the upgrade path when a signed-in caller hits their cap', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          message: 'This deck has 250 notes. Your plan exports 100 per file.',
          note_count: 250,
          note_limit: 100,
          requires_account: false,
        }),
        { status: 402, headers: { 'Content-Type': 'application/json' } }
      )
    );
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeApkgFile()] } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/250 notes/);
    });
    expect(
      screen.queryByRole('link', { name: /Sign in to export/i })
    ).toBeNull();
  });

  it('tells anonymous visitors what they can export before they pick a file', () => {
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    expect(screen.getByText(/Export up to 21 notes now/i)).toBeTruthy();
  });
});

describe('ApkgCsvExportForm with a zip of several decks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks which deck to export and sends the one picked', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'choose_deck',
            decks: ['One.apkg', 'Two.apkg'],
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response('Model,Front,Back,Tags\r\n', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'X-Card-Count': '1',
          },
        })
      );
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:csv');
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(['z'], 'decks.zip')] },
    });
    fireEvent.submit(input.closest('form')!);

    fireEvent.click(await screen.findByLabelText('Two'));
    fireEvent.click(screen.getByRole('button', { name: 'Export this deck' }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    const body = fetchSpy.mock.calls[1][1]?.body as FormData;
    expect(body.get('deck_entry')).toBe('Two.apkg');
  });
});

type GtagGlobal = { gtag?: ReturnType<typeof vi.fn> };

function gtagEventNames(): unknown[] {
  const gtag = (globalThis as GtagGlobal).gtag;
  return (gtag?.mock.calls ?? []).map(([, name]) => name);
}

function csvResponse(): Response {
  return new Response('Model,Front,Back,Tags\r\nBasic,Q,A,\r\n', {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'X-Card-Count': '1',
    },
  });
}

function submitFile(file: File): void {
  render(
    <MemoryRouter>
      <ApkgCsvExportForm />
    </MemoryRouter>
  );
  const input = screen.getByLabelText(
    /Choose \.apkg file/i
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.submit(input.closest('form')!);
}

describe('ApkgCsvExportForm Google Analytics events', () => {
  beforeEach(() => {
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:csv');
    (globalThis as GtagGlobal).gtag = vi.fn();
  });

  afterEach(() => {
    delete (globalThis as GtagGlobal).gtag;
    vi.restoreAllMocks();
  });

  it('sends apkg_csv_started and apkg_csv_downloaded when the CSV arrives', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(csvResponse());

    submitFile(makeApkgFile());

    await screen.findByText(/Exported 1 note/i);
    expect(gtagEventNames()).toEqual([
      'apkg_csv_started',
      'apkg_csv_downloaded',
    ]);
  });

  it('sends only apkg_csv_started when the server refuses the deck', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 401 })
    );

    submitFile(makeApkgFile());

    await screen.findByRole('alert');
    expect(gtagEventNames()).toEqual(['apkg_csv_started']);
  });

  it('sends apkg_csv_started once when a zip asks which deck to export', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'choose_deck',
            decks: ['One.apkg', 'Two.apkg'],
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(csvResponse());

    submitFile(new File(['z'], 'decks.zip'));
    fireEvent.click(await screen.findByLabelText('Two'));
    fireEvent.click(screen.getByRole('button', { name: 'Export this deck' }));

    await screen.findByText(/Exported 1 note/i);
    expect(gtagEventNames()).toEqual([
      'apkg_csv_started',
      'apkg_csv_downloaded',
    ]);
  });

  it('sends apkg_csv_started and no apkg_csv_downloaded when the server refuses a zip as not a deck', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ code: 'not_a_deck' }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    submitFile(new File(['z'], 'notes.zip'));

    await screen.findByRole('button', { name: 'Make a deck from it' });
    expect(gtagEventNames()).toEqual(['apkg_csv_started']);
  });

  it('sends apkg_csv_started and apkg_csv_downloaded for a deck handed over from the upload page', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(csvResponse());
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/convert/apkg-to-csv',
            state: { handoffFile: makeApkgFile('Biology.apkg') },
          },
        ]}
      >
        <ApkgCsvExportForm />
      </MemoryRouter>
    );

    await screen.findByText(/Exported 1 note/i);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(gtagEventNames()).toEqual([
      'apkg_csv_started',
      'apkg_csv_downloaded',
    ]);
  });

  it('sends nothing when the file is not a deck', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    submitFile(new File(['x'], 'notes.txt'));

    await screen.findByRole('alert');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(gtagEventNames()).toEqual([]);
  });
});

describe('ApkgCsvExportForm Hotjar suppression', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('suppresses the picked filename and the exported deck name', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(csvResponse());
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:csv');
    render(
      <MemoryRouter>
        <ApkgCsvExportForm />
      </MemoryRouter>
    );
    const input = screen.getByLabelText(
      /Choose \.apkg file/i
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [makeApkgFile('synthetic-notes.apkg')] },
    });

    expect(
      screen.getByText('synthetic-notes.apkg').closest('[data-hj-suppress]')
    ).not.toBeNull();
    expect(document.querySelector('[title*="synthetic"]')).toBeNull();

    fireEvent.submit(input.closest('form')!);
    const success = await screen.findByText(/Exported 1 note/i);
    expect(success.closest('[data-hj-suppress]')).not.toBeNull();
  });

  it('suppresses the deck names offered from a zip', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 'choose_deck',
          decks: ['synthetic-one.apkg', 'synthetic-two.apkg'],
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    );
    submitFile(new File(['z'], 'synthetic-decks.zip'));

    const option = await screen.findByLabelText('synthetic-two');
    expect(option.closest('[data-hj-suppress]')).not.toBeNull();
  });
});

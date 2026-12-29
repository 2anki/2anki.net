import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../../lib/i18n';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { useCardUsage } from '../../../../lib/hooks/useCardUsage';
import { get2ankiApi } from '../../../../lib/backend/get2ankiApi';
import UploadForm from './UploadForm';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(() => ({
    data: undefined,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  })),
}));

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
  })),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

function renderUploadForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('UploadForm dropzone in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders the idle drop prompt in German', () => {
    renderUploadForm();
    expect(screen.getByText('Zieh deine Dateien hierher')).toBeInTheDocument();
  });

  it('translates the choose-files button and the formats line', () => {
    renderUploadForm();
    expect(screen.getByText('Dateien auswählen')).toBeInTheDocument();
    expect(
      screen.getAllByText(
        'Notion-Export (.zip oder der entpackte Ordner), PDF, Word, PowerPoint, Excel, CSV, Markdown, HTML, EPUB, OPML oder eine Textdatei'
      ).length
    ).toBeGreaterThan(0);
  });

  it('translates the line saying files are deleted after 2 hours', () => {
    renderUploadForm();
    expect(
      screen.getByText('Dateien werden nach 2 Stunden gelöscht.')
    ).toBeInTheDocument();
  });

  it('translates the Dropbox source chip prompt in German', () => {
    renderUploadForm();
    expect(
      screen.getByText(
        'Wähle eine Datei aus deiner Dropbox, um sie in einen Stapel zu konvertieren'
      )
    ).toBeInTheDocument();
  });
});

describe('UploadForm card-limit wall in German', () => {
  beforeEach(async () => {
    vi.mocked(useUserLocals).mockReturnValue({
      data: { user: { id: 42, patreon: false } },
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    vi.mocked(useCardUsage).mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    vi.mocked(useUserLocals).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: null,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useUserLocals>);
    vi.mocked(useCardUsage).mockReturnValue(null);
    vi.mocked(get2ankiApi).mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    } as unknown as ReturnType<typeof get2ankiApi>);
    await i18n.changeLanguage('en');
  });

  it('translates the locked-state title and drops the English literal', () => {
    renderUploadForm();
    expect(
      screen.getByText('Du hast diesen Monat alle 100 Karten genutzt')
    ).toBeInTheDocument();
    expect(screen.queryByText(/You've used all/i)).not.toBeInTheDocument();
  });

  it('translates the Day Pass and See plans actions in the locked wall', () => {
    renderUploadForm();
    expect(
      screen.getByRole('button', { name: /Day Pass holen/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Tarife ansehen' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'See plans' })
    ).not.toBeInTheDocument();
  });

  it('explains a refused Day Pass checkout in German', async () => {
    renderUploadForm();
    fireEvent.click(screen.getByRole('button', { name: /Day Pass holen/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Der Checkout konnte nicht gestartet werden. Versuch es erneut oder schreib an support@2anki.net.'
    );
  });

  it('says to confirm the email in German when the pass is refused over an unproven plan', async () => {
    vi.mocked(get2ankiApi).mockReturnValue({
      startPassCheckout: vi.fn().mockResolvedValue({
        status: 'conflict',
        code: 'confirm_address',
        expiresAt: null,
      }),
    } as unknown as ReturnType<typeof get2ankiApi>);
    renderUploadForm();
    fireEvent.click(screen.getByRole('button', { name: /Day Pass holen/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Für diese E-Mail-Adresse läuft schon ein Plan.'
    );
  });

  it('explains an unreachable Day Pass checkout in German with the general retry message', async () => {
    vi.mocked(get2ankiApi).mockReturnValue({
      startPassCheckout: vi.fn().mockRejectedValue(new TypeError('offline')),
    } as unknown as ReturnType<typeof get2ankiApi>);
    renderUploadForm();
    fireEvent.click(screen.getByRole('button', { name: /Day Pass holen/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Der Checkout konnte nicht gestartet werden. Versuch es erneut oder schreib an support@2anki.net.'
    );
  });
});

describe('UploadForm refusal of a file that is not a PowerPoint, in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await i18n.changeLanguage('en');
  });

  it('shows the German export advice for the not_a_powerpoint code', async () => {
    const jsonBody = {
      code: 'not_a_powerpoint',
      message:
        "This file isn't a PowerPoint presentation. Export it as .pptx from PowerPoint, Keynote, or Google Slides, then upload it again.",
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );
    const { container } = renderUploadForm();
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['<html></html>'], 'slides.pptx')],
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        /Diese Datei ist keine PowerPoint-Präsentation\. Exportiere sie in PowerPoint, Keynote oder Google Slides als \.pptx und lade sie dann erneut hoch\./
      )
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain("isn't a PowerPoint");
  });
});

describe('UploadForm refusal of a page nested too deeply, in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await i18n.changeLanguage('en');
  });

  it('shows the German advice for the nested_too_deeply code', async () => {
    const jsonBody = {
      code: 'nested_too_deeply',
      message:
        'This file has too many blocks nested inside each other to convert. Move the most deeply nested blocks to the top level, then upload the file again.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );
    const { container } = renderUploadForm();
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['<html></html>'], 'notes.html')],
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        /Diese Datei enthält zu viele ineinander verschachtelte Blöcke und kann nicht konvertiert werden\. Verschiebe die am tiefsten verschachtelten Blöcke auf die oberste Ebene und lade die Datei dann erneut hoch\./
      )
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('nested inside each other');
  });
});

describe('UploadForm refusal of a PowerPoint that unpacks past the limit, in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await i18n.changeLanguage('en');
  });

  it('shows the German PowerPoint step for zip_too_large, not the English server message', async () => {
    const jsonBody = {
      code: 'zip_too_large',
      message:
        'This upload is too large to process — it decompresses to over 2.0 GB. Split it into smaller uploads and try again.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        redirected: false,
        status: 400,
        clone: () => ({ json: () => Promise.resolve(jsonBody) }),
        text: () => Promise.resolve(JSON.stringify(jsonBody)),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      })
    );
    const { container } = renderUploadForm();
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'slides.pptx')],
    });
    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });

    expect(
      await screen.findByText(
        'Dieser Upload ist zu groß für die Verarbeitung. Teile die Präsentation in kleinere Dateien mit weniger Folien auf oder komprimiere ihre Bilder und lade sie dann erneut hoch.'
      )
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('decompresses');
    expect(container.textContent).not.toContain('too large to process');
  });
});

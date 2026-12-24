import { fireEvent, render, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import UploadForm from './UploadForm';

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
    getUploads: vi.fn().mockResolvedValue([]),
    getHeldDeck: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

const FORMATS =
  'Notion export (.zip or the unzipped folder), PDF, Word, PowerPoint, Excel, CSV, Markdown, HTML, EPUB, OPML, or a text file';
const CLOUD_FORMATS =
  'Notion export (.zip), PDF, Word, PowerPoint, Excel, CSV, Markdown, HTML, EPUB, OPML, or a text file';
const FILES_DELETED = 'Files are deleted after 2 hours.';
const ALLOWANCE =
  'Without an account, you get up to 21 cards per conversion. A free account unlocks 100 cards a month.';

function setLocals(user: { id: number } | null) {
  vi.mocked(useUserLocals).mockReturnValue({
    data: { user, locals: {} },
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useUserLocals>);
}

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

function localPanel(container: HTMLElement): HTMLElement {
  const panel = container.querySelector<HTMLElement>('#upload-panel-local');
  if (panel == null) throw new Error('local drop zone not rendered');
  return panel;
}

function fileInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('#pakker');
  if (input == null) throw new Error('file input not rendered');
  return input;
}

describe('the idle drop zone', () => {
  beforeEach(() => {
    setLocals(null);
  });

  afterEach(() => {
    vi.mocked(useUserLocals).mockReset();
  });

  it('names the accepted formats in one sentence instead of format chips', () => {
    const { container } = renderUploadForm();
    const panel = localPanel(container);

    expect(within(panel).getByText(FORMATS)).toBeInTheDocument();
    expect(within(panel).queryByText('.opml')).not.toBeInTheDocument();
    expect(within(panel).queryByText('.zip')).not.toBeInTheDocument();
  });

  it('drops the CSV column hint and the folder hint', () => {
    const { container } = renderUploadForm();
    const panel = localPanel(container);

    expect(
      within(panel).queryByText(/Name your columns front and back/)
    ).not.toBeInTheDocument();
    expect(
      within(panel).queryByText(/Folders work too/)
    ).not.toBeInTheDocument();
  });

  it('ends with the line saying files are deleted after 2 hours', () => {
    const { container } = renderUploadForm();
    const panel = localPanel(container);
    const deletion = within(panel).getByText(FILES_DELETED);
    const content = panel.querySelector('[class*="stateContent"]');
    const elements = Array.from(content?.querySelectorAll('*') ?? []);

    expect(elements.at(-1)).toBe(deletion);
  });

  it('names the file input after the drop prompt and the button only', () => {
    const { container } = renderUploadForm();

    expect(fileInput(container)).toHaveAccessibleName(
      'Drop your files here or Choose files'
    );
  });

  it('describes the file input with the formats sentence', () => {
    const { container } = renderUploadForm();

    expect(fileInput(container)).toHaveAccessibleDescription(FORMATS);
  });

  it('shows the signed-out allowance without reading it into the input name', () => {
    const { container } = renderUploadForm();
    const input = fileInput(container);

    expect(
      within(localPanel(container)).getByText(ALLOWANCE)
    ).toBeInTheDocument();
    expect(input).not.toHaveAccessibleName(/21 cards/);
    expect(input).not.toHaveAccessibleName(/deleted after/);
    expect(input).not.toHaveAccessibleDescription(/21 cards|deleted after/);
  });

  it('keeps the allowance out for a signed-in account', () => {
    setLocals({ id: 7 });
    const { container } = renderUploadForm();

    expect(
      within(localPanel(container)).queryByText(ALLOWANCE)
    ).not.toBeInTheDocument();
    expect(
      within(localPanel(container)).getByText(FILES_DELETED)
    ).toBeInTheDocument();
  });

  it('names the formats in the Dropbox panel instead of chips', () => {
    const { container } = renderUploadForm();
    const panel = container.querySelector<HTMLElement>('#upload-panel-dropbox');
    if (panel == null) throw new Error('Dropbox panel not rendered');

    expect(within(panel).getByText(CLOUD_FORMATS)).toBeInTheDocument();
    expect(
      within(panel).queryByText(/unzipped folder/)
    ).not.toBeInTheDocument();
    expect(within(panel).queryByText('.csv')).not.toBeInTheDocument();
  });

  it('names the formats in the Google Drive panel instead of chips', () => {
    const previousClient = process.env.REACT_APP_GOOGLE_CLIENT_ID;
    const previousKey = process.env.REACT_APP_GOOGLE_API_KEY;
    process.env.REACT_APP_GOOGLE_CLIENT_ID = 'test-client';
    process.env.REACT_APP_GOOGLE_API_KEY = 'AIza' + 'fake-test-key';
    try {
      const { container } = renderUploadForm();
      const panel = container.querySelector<HTMLElement>(
        '#upload-panel-google-drive'
      );
      if (panel == null) throw new Error('Drive panel not rendered');

      expect(within(panel).getByText(CLOUD_FORMATS)).toBeInTheDocument();
      expect(
        within(panel).queryByText(/unzipped folder/)
      ).not.toBeInTheDocument();
      expect(within(panel).queryByText('.csv')).not.toBeInTheDocument();
    } finally {
      restoreEnv('REACT_APP_GOOGLE_CLIENT_ID', previousClient);
      restoreEnv('REACT_APP_GOOGLE_API_KEY', previousKey);
    }
  });

  it('shows the formats line one step quieter than the drop prompt', () => {
    const { container } = renderUploadForm();
    const panel = within(localPanel(container));

    expect(panel.getByText(FORMATS).className).toMatch(/formatsLine/);
    expect(panel.getByText(FILES_DELETED).className).toMatch(/finePrint/);
    expect(panel.getByText(ALLOWANCE).className).toMatch(/finePrint/);
  });

  it('keeps the lines under the drop prompt in place, out of sight, while a file is dragged over the page', () => {
    const { container } = renderUploadForm();
    const panel = within(localPanel(container));

    fireEvent.dragEnter(document.body);

    expect(panel.getByText('Drop it right here')).toBeVisible();
    for (const line of [FORMATS, ALLOWANCE, FILES_DELETED, 'Choose files']) {
      expect(panel.getByText(line)).not.toBeVisible();
    }
  });

  it('keeps the lines in place for a signed-in account while a file is dragged over the page', () => {
    setLocals({ id: 7 });
    const { container } = renderUploadForm();
    const panel = within(localPanel(container));

    fireEvent.dragEnter(document.body);

    expect(panel.getByText('Drop it right here')).toBeVisible();
    for (const line of [FORMATS, FILES_DELETED, 'Choose files']) {
      expect(panel.getByText(line)).not.toBeVisible();
    }
  });

  it('shows the lines under the drop prompt again once the drag leaves', () => {
    const { container } = renderUploadForm();
    const panel = within(localPanel(container));

    fireEvent.dragEnter(document.body);
    fireEvent.dragLeave(document.body);

    expect(panel.getByText('Drop your files here')).toBeVisible();
    for (const line of [FORMATS, ALLOWANCE, FILES_DELETED, 'Choose files']) {
      expect(panel.getByText(line)).toBeVisible();
    }
  });

  it.each(['formatsLine', 'finePrint'])(
    'draws the %s text in the secondary colour audited at AA on the drop zone',
    (className) => {
      const css = readFileSync(
        join(__dirname, 'UploadForm.module.css'),
        'utf8'
      );
      const rule = new RegExp(String.raw`\.${className}\s*\{([^}]*)\}`).exec(
        css
      );

      expect(rule?.[1]).toMatch(/color:\s*var\(--color-text-secondary\)/);
    }
  );
});

describe('the inline layout of the idle drop zone', () => {
  function renderInline(target: HTMLElement | null) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <UploadForm
            setErrorMessage={vi.fn()}
            sample
            idleNotesTarget={target}
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
  }

  function notesTarget(): HTMLElement {
    const target = document.createElement('div');
    document.body.appendChild(target);
    return target;
  }

  beforeEach(() => {
    setLocals(null);
  });

  afterEach(() => {
    vi.mocked(useUserLocals).mockReset();
    document.body.innerHTML = '';
  });

  it('keeps the panel layout and its notes when no notes target is given', () => {
    const { container } = renderUploadForm();
    const panel = localPanel(container);

    expect(panel.className).not.toMatch(/dropZoneInline/);
    expect(panel).not.toHaveAttribute('data-layout');
    expect(within(panel).getByText(ALLOWANCE)).toBeVisible();
    expect(within(panel).getByText(FILES_DELETED)).toBeVisible();
  });

  it('lays the idle zone out inline and marks it for the host page', () => {
    const { container } = renderInline(notesTarget());
    const panel = localPanel(container);

    expect(panel.className).toMatch(/dropZoneInline/);
    expect(panel).toHaveAttribute('data-layout', 'inline');
  });

  it('moves the allowance, the sample line and the deletion note to the target', () => {
    const target = notesTarget();
    const { container } = renderInline(target);
    const panel = within(localPanel(container));
    const notes = within(target);

    for (const line of [ALLOWANCE, FILES_DELETED]) {
      expect(notes.getByText(line)).toBeVisible();
      expect(panel.queryByText(line)).toBeNull();
    }
    expect(notes.getByRole('button', { name: 'Try a sample' })).toBeVisible();
    expect(panel.queryByRole('button', { name: 'Try a sample' })).toBeNull();
  });

  it('keeps the input name and the formats description on the inline zone', () => {
    const { container } = renderInline(notesTarget());

    expect(fileInput(container)).toHaveAccessibleName(
      'Drop your files here or Choose files'
    );
    expect(fileInput(container)).toHaveAccessibleDescription(FORMATS);
    expect(
      within(localPanel(container)).getByText('Choose files')
    ).toBeVisible();
  });

  it('renders no notes anywhere while the target is not mounted yet', () => {
    const { container } = renderInline(null);

    expect(within(document.body).queryByText(ALLOWANCE)).toBeNull();
    expect(within(document.body).queryByText(FILES_DELETED)).toBeNull();
    expect(localPanel(container).className).toMatch(/dropZoneInline/);
  });

  it('lets the inline zone drop the panel height', () => {
    const css = readFileSync(join(__dirname, 'UploadForm.module.css'), 'utf8');
    const rule = /\.dropZoneInline\s*\{([^}]*)\}/.exec(css);

    expect(rule?.[1]).toMatch(/min-height:\s*auto/);
  });
});

describe('the drop zone strings in every locale', () => {
  const LOCALES = ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'ru'];

  function upload(locale: string) {
    const common = JSON.parse(
      readFileSync(
        join(__dirname, '../../../../lib/i18n/locales', locale, 'common.json'),
        'utf8'
      )
    );
    return common.upload;
  }

  it.each(LOCALES)('says Making your deck with no ellipsis in %s', (locale) => {
    expect(upload(locale).form.makingDeck).not.toMatch(/…|\.\.\./);
  });

  it.each(LOCALES)(
    'has no dash or ellipsis in the new page and formats copy in %s',
    (locale) => {
      const strings = upload(locale);
      const lines = [
        strings.page.title,
        strings.page.subtitle,
        strings.dropzone.formats,
        strings.dropzone.formatsCloud,
        strings.form.makingDeck,
      ];

      expect(
        lines.filter((line: string) => /[‐-―…]|\.\.\./.test(line))
      ).toEqual([]);
    }
  );

  it.each(LOCALES)(
    'keeps the format names untranslated in the %s formats line',
    (locale) => {
      const formats: string = upload(locale).dropzone.formats;

      for (const name of [
        'Notion',
        '.zip',
        'PDF',
        'Word',
        'PowerPoint',
        'Excel',
        'CSV',
        'Markdown',
        'HTML',
        'EPUB',
        'OPML',
      ]) {
        expect(formats).toContain(name);
      }
    }
  );

  it.each(LOCALES)(
    'no longer carries the column or folder hint in %s',
    (locale) => {
      const dropzone = upload(locale).dropzone;

      expect(Object.keys(dropzone)).not.toContain('csvHint');
      expect(Object.keys(dropzone)).not.toContain('folderHint');
    }
  );
});

function restoreEnv(name: string, previous: string | undefined) {
  if (previous === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = previous;
  }
}

describe('the Google Drive panel', () => {
  it.each([
    ['a signed-out visitor', null],
    ['a signed-in user', { id: 7 }],
  ])(
    'tells %s that Google Drive import is unavailable and keeps its button',
    (_who, user) => {
      const previousClient = process.env.REACT_APP_GOOGLE_CLIENT_ID;
      const previousKey = process.env.REACT_APP_GOOGLE_API_KEY;
      process.env.REACT_APP_GOOGLE_CLIENT_ID = 'test-client';
      process.env.REACT_APP_GOOGLE_API_KEY = 'AIza' + 'fake-test-key';
      setLocals(user);
      try {
        const { container } = renderUploadForm();
        const panel = container.querySelector<HTMLElement>(
          '#upload-panel-google-drive'
        );
        if (panel == null) throw new Error('Drive panel not rendered');

        expect(
          within(panel).getByText(
            'Google Drive import isn’t working right now. Upload the file from your device instead.'
          )
        ).toBeInTheDocument();
        expect(
          within(panel).getByRole('button', {
            name: 'Choose from Google Drive',
            hidden: true,
          })
        ).toBeInTheDocument();
      } finally {
        restoreEnv('REACT_APP_GOOGLE_CLIENT_ID', previousClient);
        restoreEnv('REACT_APP_GOOGLE_API_KEY', previousKey);
      }
    }
  );
});

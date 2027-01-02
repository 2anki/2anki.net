import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TemplatesPage from './TemplatesPage';
import { PREVIEW_READY_TYPE } from './components/PreviewFrame';
import i18n from '../../lib/i18n';
import * as templatesApi from '../../lib/backend/templates';
import { NoteTypeStarter } from '../../lib/backend/templates';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';

const sampleStarter: NoteTypeStarter = {
  id: 'basic-clean',
  name: 'Clean Basic',
  description: 'A minimal, clean basic note type',
  baseType: 'basic',
  noteType: {
    id: 1,
    name: 'Basic',
    type: 0,
    tmpls: [
      {
        name: 'Card 1',
        ord: 0,
        qfmt: '{{Front}}',
        afmt: '{{FrontSide}}<hr>{{Back}}',
      },
    ],
    flds: [
      { name: 'Front', ord: 0 },
      { name: 'Back', ord: 1 },
    ],
    css: '.card { color: black; }',
  },
  previewData: { Front: 'Capital of France?', Back: 'Paris' },
  tags: ['basic'],
};

const clozeStarter: NoteTypeStarter = {
  id: 'cloze-modern',
  name: 'Modern Cloze',
  description: 'A cloze deletion template',
  baseType: 'cloze',
  noteType: {
    id: 2,
    name: 'Cloze',
    type: 1,
    tmpls: [
      {
        name: 'Cloze',
        ord: 0,
        qfmt: '{{cloze:Text}}',
        afmt: '{{cloze:Text}}<br>{{Extra}}',
      },
    ],
    flds: [
      { name: 'Text', ord: 0 },
      { name: 'Extra', ord: 1 },
    ],
    css: '',
  },
  previewData: {
    Text: 'Capital of {{c1::France}} is {{c2::Paris}}',
    Extra: 'European geography',
  },
  tags: ['cloze'],
};

function renderPage() {
  return render(
    <HelmetProvider>
      <MemoryRouter>
        <TemplatesPage />
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('TemplatesPage', () => {
  let getDefaults: ReturnType<typeof vi.spyOn>;
  let download: ReturnType<typeof vi.spyOn>;
  const createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(
    () => 'blob:fake'
  );
  const revokeObjectURL = vi.fn<(url: string) => void>();
  const clickSpy = vi.fn<() => void>();

  beforeEach(() => {
    getDefaults = vi.spyOn(templatesApi, 'getDefaultNoteTypes');
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [],
      hiddenIds: [],
    });
    download = vi.spyOn(templatesApi, 'downloadNoteTypeApkg');
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    clickSpy.mockClear();
    globalThis.URL.createObjectURL = createObjectURL;
    globalThis.URL.revokeObjectURL = revokeObjectURL;
    HTMLAnchorElement.prototype.click = clickSpy;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the page title and subtitle', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: /note types/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/open the \.apkg in Anki/i)).toBeInTheDocument();
  });

  it('marks the English starter name and description from the server as English', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    await i18n.changeLanguage('ja');
    try {
      renderPage();

      const name = await screen.findByRole('button', { name: 'Clean Basic' });
      expect(name.closest('[lang]')).toHaveAttribute('lang', 'en');
      expect(
        screen.getByText(sampleStarter.description).closest('[lang]')
      ).toHaveAttribute('lang', 'en');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('lists every starter returned by the API', async () => {
    getDefaults.mockResolvedValue([sampleStarter, clozeStarter]);
    renderPage();

    expect(
      await screen.findByRole('button', { name: 'Clean Basic' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Modern Cloze' })
    ).toBeInTheDocument();
    expect(
      screen.getByText('A minimal, clean basic note type')
    ).toBeInTheDocument();
  });

  it('expands a collection in place and searches even the collapsed cards', async () => {
    getDefaults.mockResolvedValue(
      ['Moon', 'Sun', 'Venus', 'Earth', 'Mars'].map((name) => ({
        ...sampleStarter,
        name,
        id: name,
        tags: ['community'],
      }))
    );
    renderPage();
    const group = within(
      await screen.findByRole('region', { name: 'Community templates' })
    );
    const expand = group.getByRole('button', { name: 'View all 5' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(group.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(expand);
    expect(group.getAllByRole('listitem')).toHaveLength(5);
    expect(expand).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(group.getByRole('button', { name: 'Show less' }));
    expect(
      group.queryByRole('button', { name: 'Mars' })
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'Mars' },
    });
    expect(group.getByRole('button', { name: 'Mars' })).toBeInTheDocument();
    expect(group.getAllByRole('listitem')).toHaveLength(1);
  });

  it('keeps saved layouts one jump away with the latest saves first', async () => {
    getDefaults.mockResolvedValue([]);
    vi.mocked(templatesApi.getUserTemplates).mockResolvedValue({
      templates: ['First', 'Middle', 'Next', 'Newest'].map((name) => ({
        ...sampleStarter,
        id: name,
        name,
      })),
      hiddenIds: [],
    });
    renderPage();
    const jump = await screen.findByRole('link', { name: 'Your note types' });
    const group = screen.getByRole('region', { name: 'Your note types' });
    expect(jump).toHaveAttribute(
      'href',
      '#' + group.getAttribute('aria-labelledby')
    );
    expect(within(group).getAllByRole('listitem')[0]).toHaveTextContent(
      'Newest'
    );
  });

  it('keeps fields in the expanded preview for each note type', async () => {
    getDefaults.mockResolvedValue([sampleStarter, clozeStarter]);
    renderPage();

    await screen.findByRole('searchbox');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    for (const [name, fields] of [
      ['Clean Basic', 'Front · Back'],
      ['Modern Cloze', 'Text · Extra'],
    ]) {
      expect(screen.queryByText(fields)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name }));
      const dialog = within(screen.getByRole('dialog', { name }));
      expect(dialog.getByText(fields)).toBeInTheDocument();
      fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    }
  });

  it('combines search with the chosen filter and clears both after no matches', async () => {
    getDefaults.mockResolvedValue([sampleStarter, clozeStarter]);
    renderPage();
    const search = await screen.findByRole('searchbox', {
      name: 'Search templates',
    });
    fireEvent.change(search, { target: { value: '  EXTRA  ' } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Modern Cloze' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Basic' }));
    expect(screen.getByText('No matching note types')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('offers a single reset while filters still match and restores the full library', async () => {
    getDefaults.mockResolvedValue([sampleStarter, clozeStarter]);
    renderPage();
    const search = await screen.findByRole('searchbox');
    fireEvent.change(search, { target: { value: 'Extra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cloze' }));

    expect(screen.getByRole('status')).toHaveTextContent('Results 1');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(search).toHaveFocus();
    expect(search).toHaveValue('');
    expect(
      screen.getByRole('button', { name: /^All/, pressed: true })
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(
      screen.queryByRole('button', { name: 'Clear filters' })
    ).not.toBeInTheDocument();
  });

  it('keeps search terms and template details out of the gallery usage event', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    renderPage();
    const input = await screen.findByRole('searchbox');
    const send = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}'));
    fireEvent.change(input, { target: { value: 'private' } });
    fireEvent.change(input, { target: { value: 'private notes' } });
    expect(input).toHaveAttribute('data-hj-suppress');
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(
      '/api/events/track',
      expect.objectContaining({
        body: JSON.stringify({
          name: 'note_type_gallery_used',
          props: { action: 'search' },
        }),
      })
    );
  });

  it('filters the visible library by subject without restoring hidden or duplicated templates', async () => {
    const vocabulary = {
      ...sampleStarter,
      id: 'vocab',
      name: 'Words',
      tags: ['language'],
    };
    const code = {
      ...sampleStarter,
      id: 'programming',
      name: 'Code Card',
      tags: ['code'],
    };
    getDefaults.mockResolvedValue([sampleStarter, clozeStarter, vocabulary]);
    vi.mocked(templatesApi.getUserTemplates).mockResolvedValue({
      templates: [vocabulary],
      hiddenIds: [sampleStarter.id],
    });
    vi.mocked(templatesApi.getOfficialNoteTypes).mockResolvedValue([code]);
    renderPage();
    await screen.findByRole('searchbox');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Language' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(
      screen.getByRole('region', { name: 'Your note types' })
    ).toHaveTextContent('Words');
    fireEvent.change(
      screen.getByRole('combobox', { name: 'More categories' }),
      { target: { value: 'code' } }
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(
      screen.getByRole('region', { name: 'Official 2anki templates' })
    ).toHaveTextContent('Code Card');
    expect(
      screen.queryByRole('button', { name: 'Clean Basic' })
    ).not.toBeInTheDocument();
  });

  it('links to the exact source in the gallery and in the expanded preview', async () => {
    const url =
      'https://github.com/2anki/2anki.net/tree/' +
      'a'.repeat(40) +
      '/src/templates/anking-basic';
    getDefaults.mockResolvedValue([
      {
        ...sampleStarter,
        id: 'community-anking-basic',
        name: 'AnKing Basic (2anki)',
        tags: ['basic', 'community', 'medical'],
        source: { url, license: 'AGPLv3' },
      },
    ]);
    renderPage();
    const name = 'Source and license (AGPLv3)';
    const link = await screen.findByRole('link', { name });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    fireEvent.click(
      screen.getByRole('button', { name: 'AnKing Basic (2anki)' })
    );
    expect(
      within(screen.getByRole('dialog')).getByRole('link', { name })
    ).toHaveAttribute('href', url);
  });

  it('does not print arbitrary saved license labels beside a valid source', async () => {
    getDefaults.mockResolvedValue([]);
    vi.mocked(templatesApi.getUserTemplates).mockResolvedValue({
      templates: [
        {
          ...sampleStarter,
          source: {
            url:
              'https://github.com/2anki/2anki.net/tree/' +
              'a'.repeat(40) +
              '/src/templates/anking',
            license: 'Private title',
          },
        },
      ],
      hiddenIds: [],
    });
    renderPage();
    await screen.findByRole('searchbox');
    expect(screen.getByText(sampleStarter.name)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Private title/ })
    ).not.toBeInTheDocument();
  });

  it('includes science-only layouts in Math & science', async () => {
    getDefaults.mockResolvedValue([
      { ...sampleStarter, tags: ['science'] },
      clozeStarter,
    ]);
    renderPage();
    fireEvent.change(
      await screen.findByRole('combobox', { name: 'More categories' }),
      { target: { value: 'math' } }
    );
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: sampleStarter.name })
    ).toBeInTheDocument();
  });

  it('ignores arbitrary source links on saved templates', async () => {
    getDefaults.mockResolvedValue([]);
    vi.mocked(templatesApi.getUserTemplates).mockResolvedValue({
      templates: [
        {
          ...sampleStarter,
          source: { url: 'https://example.org/source', license: 'AGPLv3' },
        },
      ],
      hiddenIds: [],
    });
    renderPage();
    await screen.findByRole('searchbox');
    expect(screen.getByText(sampleStarter.name)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /source and license/i })
    ).not.toBeInTheDocument();
  });

  it('groups tagged starters under Community while respecting saved copies and hidden layouts', async () => {
    const layout = {
      ...sampleStarter,
      id: 'community-prettify-nord',
      name: 'Prettify Nord',
      tags: ['community', 'basic'],
    };
    const hidden = {
      ...layout,
      id: 'community-library',
      name: 'AnkiForge Library',
    };
    getDefaults.mockResolvedValue([sampleStarter, layout, hidden]);
    vi.mocked(templatesApi.getUserTemplates).mockResolvedValue({
      templates: [{ ...layout, id: 'saved-copy', name: 'My copy' }],
      hiddenIds: [hidden.id],
    });
    renderPage();

    const community = await screen.findByRole('region', {
      name: 'Community templates',
    });
    expect(within(community).getAllByRole('listitem')).toHaveLength(1);
    expect(
      within(community).getByRole('link', { name: 'Customize' })
    ).toHaveAttribute('href', '/templates/edit/community-prettify-nord');
    expect(
      screen.getByRole('region', { name: 'Your note types' })
    ).toHaveTextContent('My copy');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByText(hidden.name)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'nord' },
    });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(community).toHaveTextContent(layout.name);
  });

  it('puts Community templates first and keeps both Night Mode editor links', async () => {
    getDefaults.mockResolvedValue([{ ...sampleStarter, id: 'starter' }]);
    vi.mocked(templatesApi.getUserTemplates).mockResolvedValue({
      templates: [{ ...sampleStarter, id: 'saved', name: 'My copy' }],
      hiddenIds: [],
    });
    const basic = {
      ...sampleStarter,
      id: 'official-abhiyan-basic',
      name: 'Abhiyan Bhandari (Night Mode)',
    };
    const cloze = {
      ...clozeStarter,
      id: 'official-abhiyan-cloze',
      name: 'Abhiyan Bhandari (Night Mode — Cloze)',
    };
    vi.mocked(templatesApi.getOfficialNoteTypes).mockResolvedValue([
      sampleStarter,
      basic,
      cloze,
    ]);
    renderPage();

    const community = await screen.findByRole('region', {
      name: 'Community templates',
    });
    expect(screen.getAllByRole('region')[0]).toBe(community);
    expect(community).toHaveTextContent(
      'Try card layouts created by other Anki users.'
    );
    const official = screen.getByRole('region', {
      name: 'Official 2anki templates',
    });
    expect(official).toHaveTextContent(sampleStarter.name);
    expect(official).not.toHaveTextContent('Abhiyan');
    for (const { name, id } of [basic, cloze]) {
      expect(
        within(community).getByRole('link', {
          name: 'Customize',
          description: name,
        })
      ).toHaveAttribute('href', `/templates/edit/${id}`);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Cloze' }));
    expect(within(community).getAllByRole('listitem')).toHaveLength(1);
    expect(community).toHaveTextContent(cloze.name);
    expect(official).not.toBeInTheDocument();
  });

  it('flips only the selected sample and keeps the answer out of DOM attributes', async () => {
    getDefaults.mockResolvedValue([sampleStarter, clozeStarter]);
    renderPage();
    await screen.findByRole('searchbox');
    const first = within(screen.getAllByRole('listitem')[0]);
    fireEvent.click(first.getByRole('button', { name: 'Show answer' }));
    const frame = first.getByTitle('Preview') as HTMLIFrameElement;
    const target = frame.contentWindow;
    if (target == null) throw new Error('frame has no window');
    const post = vi.spyOn(target, 'postMessage');
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: PREVIEW_READY_TYPE },
        source: target,
      })
    );
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ html: expect.stringContaining('Paris') }),
      '*'
    );
    expect(frame.srcdoc).not.toContain('Paris');
    expect(
      screen.getByRole('button', { name: 'Show answer' })
    ).toHaveAccessibleDescription('Modern Cloze');
    fireEvent.click(first.getByRole('button', { name: 'Show front' }));
    expect(screen.getAllByRole('button', { name: 'Show answer' })).toHaveLength(
      2
    );
  });

  it('offers customization and download without leaving the expanded preview', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    download.mockResolvedValue(new Blob(['deck']));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('link', { name: 'Customize' })).toHaveAttribute(
      'href',
      '/templates/edit/basic-clean'
    );
    fireEvent.click(dialog.getByRole('button', { name: 'Download .apkg' }));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledOnce());
    expect(download).toHaveBeenCalledWith(
      sampleStarter.noteType,
      sampleStarter.previewData
    );
  });

  it('shows an export error inside the open preview', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    download.mockRejectedValue(new Error('private detail'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Download .apkg' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(
      /could not generate .apkg/i
    );
    expect(dialog.queryByText('private detail')).not.toBeInTheDocument();
  });

  it('shows a load error when the API fails', async () => {
    getDefaults.mockRejectedValue(new Error('network down'));
    renderPage();

    expect(
      await screen.findByText(/couldn't load your note types/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/network down/i)).not.toBeInTheDocument();
  });

  it('shows an empty state when no starters are returned', async () => {
    getDefaults.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText(/no note types yet/i)).toBeInTheDocument();
  });

  it('downloads the .apkg when the Download button is clicked', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    download.mockResolvedValue(
      new Blob(['apkg'], { type: 'application/octet-stream' })
    );

    renderPage();

    const button = await screen.findByRole('button', {
      name: /download.*\.apkg/i,
    });
    fireEvent.click(button);

    await waitFor(() => {
      expect(download).toHaveBeenCalledWith(
        sampleStarter.noteType,
        sampleStarter.previewData
      );
    });
    expect(createObjectURL).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalled();
  });

  it('shows a download error if the API fails to build the apkg', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    download.mockRejectedValue(new Error('wasm missing'));

    renderPage();

    const button = await screen.findByRole('button', {
      name: /download.*\.apkg/i,
    });
    fireEvent.click(button);

    expect(
      await screen.findByText(/could not generate \.apkg/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/wasm missing/i)).not.toBeInTheDocument();
  });

  it('opens a preview dialog when the name is clicked', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    renderPage();

    const name = await screen.findByRole('button', { name: 'Clean Basic' });
    fireEvent.click(name);

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute(
      'aria-labelledby',
      'note-type-preview-title'
    );
    expect(screen.getByText('Front')).toBeInTheDocument();
    expect(screen.getByText('Back')).toBeInTheDocument();
  });

  it('hands the field content to the modal preview frames once they say ready', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    renderPage();

    const name = await screen.findByRole('button', { name: 'Clean Basic' });
    fireEvent.click(name);
    await screen.findByRole('dialog');

    const delivered = (title: string) => {
      const frame = screen.getByTitle(title) as HTMLIFrameElement;
      const target = frame.contentWindow;
      if (target == null) throw new Error('frame has no window');
      const postMessage = vi.spyOn(target, 'postMessage');
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: PREVIEW_READY_TYPE },
          source: target,
        })
      );
      return postMessage.mock.calls.at(-1)?.[0];
    };
    expect(delivered('Front')).toEqual(
      expect.objectContaining({
        html: expect.stringContaining('Capital of France?'),
      })
    );
    expect(delivered('Back')).toEqual(
      expect.objectContaining({ html: expect.stringContaining('Paris') })
    );
    expect(
      (screen.getByTitle('Front') as HTMLIFrameElement).srcdoc
    ).not.toContain('Capital of France?');
  });

  it('opens a preview dialog when the Preview button is clicked', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    renderPage();

    const previewButton = await screen.findByRole('button', {
      name: 'Preview',
      description: 'Clean Basic',
    });
    fireEvent.click(previewButton);

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute(
      'aria-labelledby',
      'note-type-preview-title'
    );
    expect(screen.getByText('Front')).toBeInTheDocument();
    expect(screen.getByText('Back')).toBeInTheDocument();
  });

  it('closes the preview when Escape is pressed', async () => {
    getDefaults.mockResolvedValue([sampleStarter]);
    renderPage();

    const name = await screen.findByRole('button', { name: 'Clean Basic' });
    fireEvent.click(name);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});

describe('TemplatesPage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  beforeEach(() => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('owns one canonical, the templates URL, over a stale prerendered one', async () => {
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    expect(canonicalHrefs()).toEqual(['https://2anki.net/templates/']);
  });
});

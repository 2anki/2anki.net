import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EditorPage from './EditorPage';
import i18n from '../../lib/i18n';
import * as templatesApi from '../../lib/backend/templates';
import { NoteTypeStarter } from '../../lib/backend/templates';

let mockOwner: number | undefined = 1;
let mockPayingLocals = { patreon: false, subscriber: true };

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: {
      user: { id: mockOwner },
      locals: { owner: mockOwner, ...mockPayingLocals },
    },
    refetch: vi.fn(),
  }),
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('./components/CodeEditor/CodeEditor', () => ({
  CodeEditor: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange: (next: string) => void;
    ariaLabel: string;
  }) => (
    <textarea
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
  default: () => null,
}));

const sampleStarter: NoteTypeStarter = {
  id: 'basic-clean',
  name: 'Clean Basic',
  description: 'A minimal note type',
  baseType: 'basic',
  noteType: {
    id: 1,
    name: 'Clean Basic',
    type: 0,
    tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' }],
    flds: [
      { name: 'Front', ord: 0 },
      { name: 'Back', ord: 1 },
    ],
    css: '.card { color: black; }',
  },
  previewData: { Front: 'Q', Back: 'A' },
  tags: [],
};

function renderEditor(mode: 'new' | 'edit', initialEntry: string) {
  return render(editorRoutes(mode, initialEntry));
}

function editorRoutes(mode: 'new' | 'edit', initialEntry: string) {
  return (
    <HelmetProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/templates/new" element={<EditorPage mode={mode} />} />
          <Route
            path="/templates/edit/:id"
            element={<EditorPage mode={mode} />}
          />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('EditorPage (new)', () => {
  beforeEach(() => {
    vi.spyOn(templatesApi, 'saveUserTemplate').mockResolvedValue({
      templates: [],
      hiddenIds: [],
    });
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [],
      hiddenIds: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the preset picker first', async () => {
    renderEditor('new', '/templates/new');
    expect(
      await screen.findByRole('button', { name: /blank basic/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /blank cloze/i })
    ).toBeInTheDocument();
  });

  it('keeps the AI prompt optional and shows the upgrade only when a free user asks', async () => {
    mockPayingLocals = { patreon: false, subscriber: false };
    try {
      renderEditor('new', '/templates/new');
      expect(
        screen.queryByTestId('note-type-ai-upgrade-panel')
      ).not.toBeInTheDocument();
      const ask = await screen.findByRole('button', { name: /Ask Claude/ });
      fireEvent.click(ask);
      expect(ask).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute(
        'href',
        '/pricing/?source=note-type-ai-paywall'
      );
      expect(
        screen.queryByRole('textbox', { name: 'Describe the note type' })
      ).not.toBeInTheDocument();
      fireEvent.click(ask);
      expect(
        screen.queryByTestId('note-type-ai-upgrade-panel')
      ).not.toBeInTheDocument();
    } finally {
      mockPayingLocals = { patreon: false, subscriber: true };
    }
  });

  it('offers sign-in in a separate tab while preserving the draft and the download', async () => {
    mockOwner = undefined;
    try {
      const editor = renderEditor('new', '/templates/new');
      fireEvent.click(
        await screen.findByRole('button', { name: /Blank Basic/ })
      );
      const link = await screen.findByRole('link', { name: 'Sign in to save' });
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('href', '/login?redirect=/templates/');
      expect(
        screen.getByRole('button', { name: 'Download .apkg' })
      ).toBeEnabled();
      expect(
        screen.queryByRole('button', { name: 'Save' })
      ).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), {
        target: { value: 'My draft' },
      });
      mockOwner = 1;
      editor.rerender(editorRoutes('new', '/templates/new'));
      expect(
        screen.getByRole('textbox', { name: 'Template name' })
      ).toHaveValue('My draft');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(
        await screen.findByRole('link', { name: 'Open Card options' })
      ).toBeInTheDocument();
      expect(templatesApi.saveUserTemplate).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'My draft' })
      );
    } finally {
      mockOwner = 1;
    }
  });

  it('searches official designs and starts a copy without changing its source', async () => {
    const official = {
      ...sampleStarter,
      id: 'official-material-basic',
      name: 'Material (Basic)',
    };
    vi.mocked(templatesApi.getOfficialNoteTypes).mockResolvedValue([official]);
    vi.mocked(templatesApi.getDefaultNoteTypes).mockResolvedValue([
      sampleStarter,
    ]);
    renderEditor('new', '/templates/new');
    fireEvent.change(await screen.findByRole('searchbox'), {
      target: { value: 'material' },
    });
    expect(
      screen.queryByRole('button', { name: 'Clean Basic' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Material (Basic)' }));
    expect(
      await screen.findByRole('textbox', { name: 'Template name' })
    ).toHaveValue('Material (Basic) (copy)');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(templatesApi.saveUserTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          id: expect.stringMatching(/^user-/),
          noteType: expect.objectContaining({
            name: 'Material (Basic) (copy)',
          }),
        })
      )
    );
    expect(official.noteType.name).toBe('Clean Basic');
  });

  it('flips the live preview independently and follows the selected editor tab', async () => {
    renderEditor('new', '/templates/new');
    fireEvent.click(await screen.findByRole('button', { name: /Blank Cloze/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show answer' }));
    expect(screen.getByRole('tab', { name: 'Front' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByTitle('Live preview: back')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Back' }));
    expect(screen.getByTitle('Live preview: back')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show front' }));
    expect(screen.getByTitle('Live preview: front')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Back' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });

  it('marks the English starter presets from the server as English', async () => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([
      sampleStarter,
    ]);
    await i18n.changeLanguage('ja');
    try {
      renderEditor('new', '/templates/new');
      const preset = await screen.findByRole('button', {
        name: /Clean Basic/,
      });
      expect(preset).toHaveAttribute('lang', 'en');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('opens the editor with My Basic when Blank Basic is picked', async () => {
    renderEditor('new', '/templates/new');
    fireEvent.click(
      await screen.findByRole('button', { name: /blank basic/i })
    );
    expect(
      await screen.findByRole('textbox', { name: /template name/i })
    ).toHaveValue('My Basic');
  });

  it('opens the editor with My Cloze when Blank Cloze is picked', async () => {
    renderEditor('new', '/templates/new');
    fireEvent.click(
      await screen.findByRole('button', { name: /blank cloze/i })
    );
    expect(
      await screen.findByRole('textbox', { name: /template name/i })
    ).toHaveValue('My Cloze');
  });

  it('renders the three editor tabs after picking a preset', async () => {
    renderEditor('new', '/templates/new');
    fireEvent.click(
      await screen.findByRole('button', { name: /blank basic/i })
    );
    await screen.findByRole('textbox', { name: /template name/i });
    expect(screen.getByRole('tab', { name: 'Front' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Back' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Styling' })).toBeInTheDocument();
  });

  it('keeps edits made during a pending save and only confirms the submitted draft', async () => {
    let complete!: () => void;
    vi.mocked(templatesApi.saveUserTemplate).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = () => resolve({ templates: [], hiddenIds: [] });
        })
    );
    renderEditor('new', '/templates/new');
    fireEvent.click(await screen.findByRole('button', { name: /Blank Basic/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), {
      target: { value: 'Still editing' },
    });
    await act(async () => complete());
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Open Card options' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(templatesApi.saveUserTemplate).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'Still editing' })
    );
  });

  it('offers an Anki download instead of a conversion link for a custom field layout', async () => {
    const layout = {
      ...sampleStarter,
      id: 'community-french-delights',
      name: 'French Delights',
      tags: ['community'],
      noteType: {
        ...sampleStarter.noteType,
        flds: [
          { name: 'French', ord: 0 },
          { name: 'Translation', ord: 1 },
        ],
        tmpls: [
          {
            name: 'French',
            ord: 0,
            qfmt: '{{French}}',
            afmt: '{{Translation}}',
          },
        ],
      },
    };
    vi.mocked(templatesApi.getDefaultNoteTypes).mockResolvedValue([layout]);
    renderEditor('new', '/templates/new');
    fireEvent.click(
      await screen.findByRole('button', { name: 'French Delights' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('.apkg');
    expect(
      screen.getByRole('button', { name: 'Download .apkg' })
    ).toBeEnabled();
    expect(
      screen.queryByRole('link', { name: 'Open Card options' })
    ).not.toBeInTheDocument();
  });

  it('saves a new template via saveUserTemplate', async () => {
    const save = vi
      .spyOn(templatesApi, 'saveUserTemplate')
      .mockResolvedValue({ templates: [], hiddenIds: [] });
    renderEditor('new', '/templates/new');
    fireEvent.click(
      await screen.findByRole('button', { name: /blank basic/i })
    );

    await screen.findByRole('textbox', { name: /template name/i });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(1);
    });
    expect(save.mock.calls[0][0].name).toBe('My Basic');
    expect(
      await screen.findByRole('link', { name: 'Open Card options' })
    ).toHaveAttribute('href', '/card-options#note-type-options');
    expect(screen.getByRole('status')).toHaveTextContent('My note types');
    fireEvent.change(screen.getByRole('textbox', { name: 'Template name' }), {
      target: { value: 'Another name' },
    });
    expect(
      screen.queryByRole('link', { name: 'Open Card options' })
    ).not.toBeInTheDocument();
  });

  it('labels a picked preset field rows by number and suppresses their names', async () => {
    renderEditor('new', '/templates/new');
    fireEvent.click(
      await screen.findByRole('button', { name: /blank basic/i })
    );
    const firstFieldName = await screen.findByRole('textbox', {
      name: 'Field 1 name',
    });

    expect(firstFieldName).toHaveValue('Front');
    expect(firstFieldName.closest('[data-hj-suppress]')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'Remove field 1' })
    ).toBeInTheDocument();
    expect(
      document.querySelectorAll(
        ['aria-label', 'placeholder']
          .map((attribute) => `[${attribute}*="Front"], [${attribute}*="Back"]`)
          .join(', ')
      )
    ).toHaveLength(0);
  });
});

describe('EditorPage (edit)', () => {
  beforeEach(() => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([
      sampleStarter,
    ]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [],
      hiddenIds: [],
    });
    vi.spyOn(templatesApi, 'saveUserTemplate').mockResolvedValue({
      templates: [],
      hiddenIds: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads an existing starter and shows its name', async () => {
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    expect(await screen.findByDisplayValue('Clean Basic')).toBeInTheDocument();
  });

  it('keeps the template source accessible while customizing a layout', async () => {
    const url =
      'https://github.com/2anki/2anki.net/tree/' +
      'a'.repeat(40) +
      '/src/templates/anking-basic';
    vi.mocked(templatesApi.getDefaultNoteTypes).mockResolvedValue([
      { ...sampleStarter, source: { url, license: 'AGPLv3' } },
    ]);
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    expect(
      await screen.findByRole('link', { name: 'Source and license (AGPLv3)' })
    ).toHaveAttribute('href', url);
  });

  it('updates the same copy when styling changes while Save as copy is pending', async () => {
    const source = {
      ...sampleStarter,
      id: 'community-library',
      tags: ['community'],
    };
    vi.mocked(templatesApi.getDefaultNoteTypes).mockResolvedValue([source]);
    const save = vi.mocked(templatesApi.saveUserTemplate);
    let complete!: () => void;
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = () => resolve({ templates: [], hiddenIds: [] });
        })
    );
    save.mockImplementationOnce(async (copy) => {
      const result = { templates: [copy], hiddenIds: [] };
      vi.mocked(templatesApi.getUserTemplates).mockResolvedValue(result);
      return result;
    });
    renderEditor('edit', '/templates/edit/community-library');
    fireEvent.click(await screen.findByRole('tab', { name: 'Styling' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save as copy' }));
    const css = '.card { color: blue; }';
    fireEvent.change(screen.getByRole('textbox', { name: 'css editor' }), {
      target: { value: css },
    });
    await act(async () => complete());
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    const first = save.mock.calls[0][0];
    expect(first.id).not.toBe(source.id);
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toMatchObject({
      id: first.id,
      name: first.name,
      noteType: { name: first.name, css },
    });
    expect(screen.getByRole('textbox', { name: 'css editor' })).toHaveValue(
      css
    );
  });

  it('shows "Save as copy" when editing a default (not owned)', async () => {
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    expect(
      await screen.findByRole('button', { name: /save as copy/i })
    ).toBeInTheDocument();
  });

  it('shows "Save" when editing a user-owned template', async () => {
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [sampleStarter],
      hiddenIds: [],
    });
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    expect(
      await screen.findByRole('button', { name: /^save$/i })
    ).toBeInTheDocument();
  });

  it('keeps a saved note type name out of the preview frame title', async () => {
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [{ ...sampleStarter, name: 'Qzx synthetic note type' }],
      hiddenIds: [],
    });
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    await screen.findByDisplayValue('Qzx synthetic note type');

    expect(screen.getByTitle('Live preview: front')).toBeInTheDocument();
    expect(document.querySelector('[title*="Qzx synthetic"]')).toBeNull();
  });

  it('keeps field names out of the field row labels and placeholders', async () => {
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [
        {
          ...sampleStarter,
          noteType: {
            ...sampleStarter.noteType,
            flds: [
              { name: 'Qzx synthetic prompt', ord: 0 },
              { name: 'Qzx synthetic answer', ord: 1 },
            ],
          },
          previewData: {},
        },
      ],
      hiddenIds: [],
    });
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    await screen.findByDisplayValue('Qzx synthetic prompt');

    expect(
      document.querySelectorAll(
        ['aria-label', 'title', 'alt', 'placeholder']
          .map((attribute) => `[${attribute}*="Qzx synthetic"]`)
          .join(', ')
      )
    ).toHaveLength(0);
  });

  it('keeps the note type name, field names and template code inside Hotjar-suppressed elements', async () => {
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [
        {
          ...sampleStarter,
          name: 'Qzx synthetic note type',
          noteType: {
            ...sampleStarter.noteType,
            name: 'Qzx synthetic note type',
            flds: [{ name: 'Qzx synthetic prompt', ord: 0 }],
          },
          previewData: { 'Qzx synthetic prompt': 'Qzx synthetic value' },
        },
      ],
      hiddenIds: [],
    });
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);

    const suppressed = [
      await screen.findByDisplayValue('Qzx synthetic note type'),
      screen.getByDisplayValue('Qzx synthetic prompt'),
      screen.getByDisplayValue('Qzx synthetic value'),
      screen.getByTitle('Live preview: front'),
    ];
    for (const element of suppressed) {
      expect(element.closest('[data-hj-suppress]')).not.toBeNull();
    }
  });

  it.each([1, 2])(
    'labels field row %i by its number',
    async (fieldNumber: number) => {
      renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
      await screen.findByDisplayValue('Front');

      expect(
        screen.getByRole('textbox', {
          name: `Field ${fieldNumber} preview value`,
        })
      ).toHaveAttribute('placeholder', 'Preview value');
      expect(
        screen.getByRole('button', { name: `Remove field ${fieldNumber}` })
      ).toBeInTheDocument();
    }
  );

  it('shows a not-found message when the id is missing', async () => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([]);
    renderEditor('edit', '/templates/edit/missing-id');
    expect(
      await screen.findByText(/this note type no longer exists/i)
    ).toBeInTheDocument();
  });

  it('loads a starter that lives only in the official set', async () => {
    const officialStarter: NoteTypeStarter = {
      ...sampleStarter,
      id: 'official-only-notion-basic',
      name: 'Only Notion (Basic)',
    };
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([
      officialStarter,
    ]);
    renderEditor('edit', `/templates/edit/${officialStarter.id}`);
    expect(
      await screen.findByDisplayValue('Only Notion (Basic)')
    ).toBeInTheDocument();
  });
});

describe('EditorPage chat (modify path)', () => {
  beforeEach(() => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([
      sampleStarter,
    ]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [sampleStarter],
      hiddenIds: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function openChatReady() {
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    await screen.findByDisplayValue('Clean Basic');
    return screen.getByRole('textbox', {
      name: /ask claude/i,
    }) as HTMLInputElement;
  }

  it('shows "Nothing changed" when Claude returns the same starter', async () => {
    vi.spyOn(templatesApi, 'aiModifyNoteType').mockResolvedValue({
      reply: 'Switched to a clean, minimal design with blue accents.',
      starter: sampleStarter,
    });

    const input = await openChatReady();
    fireEvent.change(input, { target: { value: 'make it look anking style' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(
      await screen.findByText(/nothing changed\. try a more specific/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/switched to a clean, minimal design/i)
    ).not.toBeInTheDocument();
  });

  it("uses Claude's reply when the starter actually changed", async () => {
    const modified: NoteTypeStarter = {
      ...sampleStarter,
      noteType: {
        ...sampleStarter.noteType,
        css: '.card { color: midnightblue; }',
      },
    };
    vi.spyOn(templatesApi, 'aiModifyNoteType').mockResolvedValue({
      reply: 'Switched the body colour to midnight blue.',
      starter: modified,
    });

    const input = await openChatReady();
    fireEvent.change(input, { target: { value: 'use midnight blue' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(
      await screen.findByText(/switched the body colour to midnight blue/i)
    ).toBeInTheDocument();
  });

  it('shows a Try again button on error and retries with the same instruction', async () => {
    const modifySpy = vi
      .spyOn(templatesApi, 'aiModifyNoteType')
      .mockRejectedValueOnce(
        new Error('The AI is briefly unavailable — try again in a moment.')
      )
      .mockResolvedValueOnce({
        reply: 'Added a Hint field.',
        starter: {
          ...sampleStarter,
          noteType: {
            ...sampleStarter.noteType,
            flds: [...sampleStarter.noteType.flds, { name: 'Hint', ord: 2 }],
          },
        },
      });

    const input = await openChatReady();
    fireEvent.change(input, { target: { value: 'add a hint field' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    const retry = await screen.findByRole('button', { name: /try again/i });
    expect(retry).toBeInTheDocument();

    fireEvent.click(retry);

    expect(await screen.findByText(/added a hint field/i)).toBeInTheDocument();
    expect(modifySpy).toHaveBeenCalledTimes(2);
    expect(modifySpy.mock.calls[0][1]).toBe('add a hint field');
    expect(modifySpy.mock.calls[1][1]).toBe('add a hint field');
  });

  it('does not show the raw error text when Claude fails', async () => {
    vi.spyOn(templatesApi, 'aiModifyNoteType').mockRejectedValueOnce(
      new Error('upstream 502 raw detail')
    );

    const input = await openChatReady();
    fireEvent.change(input, { target: { value: 'add a hint field' } });
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }));

    expect(
      await screen.findByText(/claude didn't answer/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/upstream 502 raw detail/i)).toBeNull();
  });

  it('replaces the Ask Claude rail with the upgrade panel for a free user', async () => {
    mockPayingLocals = { patreon: false, subscriber: false };
    try {
      renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
      await screen.findByDisplayValue('Clean Basic');
      expect(
        screen.getByTestId('note-type-ai-upgrade-panel')
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /see plans/i })).toHaveAttribute(
        'href',
        '/pricing/?source=note-type-ai-paywall'
      );
      expect(
        screen.queryByPlaceholderText(/ask claude to change something/i)
      ).not.toBeInTheDocument();
    } finally {
      mockPayingLocals = { patreon: false, subscriber: true };
    }
  });
});

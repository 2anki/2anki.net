import { fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../lib/i18n';
import EditorPage from './EditorPage';
import * as templatesApi from '../../lib/backend/templates';
import { NoteTypeStarter } from '../../lib/backend/templates';

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: { locals: { owner: 1, patreon: false, subscriber: true } },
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

const SERVER_ENGLISH =
  "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page.";

const GERMAN_REFUSAL =
  'Der KI-Anbieter, den du gewählt hast, ist gerade nicht verfügbar. Es wurde kein Guthaben verbraucht. Wähle auf deiner Kontoseite einen anderen.';

function hasRefusalText(_content: string, element: Element | null): boolean {
  return (
    element?.textContent === GERMAN_REFUSAL &&
    Array.from(element.children).every(
      (child) => child.textContent !== GERMAN_REFUSAL
    )
  );
}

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

function label(key: string): string {
  return i18n.t(key, { ns: 'tools' });
}

function renderEditor(mode: 'new' | 'edit', initialEntry: string) {
  return render(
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

describe('EditorPage when the picked AI provider is not offered', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([
      sampleStarter,
    ]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [sampleStarter],
      hiddenIds: [],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: 'ai_provider_unavailable',
            message: SERVER_ENGLISH,
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  it('shows the refusal in the reader language when drafting a new note type', async () => {
    renderEditor('new', '/templates/new');
    fireEvent.click(
      await screen.findByRole('button', {
        name: new RegExp(label('templates.askClaude')),
      })
    );
    fireEvent.change(
      await screen.findByRole('textbox', {
        name: label('templates.aiPromptAria'),
      }),
      { target: { value: 'vocabulary with audio' } }
    );
    fireEvent.click(
      screen.getByRole('button', { name: label('templates.draftIt') })
    );

    expect(await screen.findByText(hasRefusalText)).toBeInTheDocument();
    expect(screen.queryByText(SERVER_ENGLISH)).toBeNull();
    expect(screen.getByRole('link', { name: 'Kontoseite' })).toHaveAttribute(
      'href',
      '/account'
    );
  });

  it('shows the refusal in the reader language when asking AI to change a note type', async () => {
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    await screen.findByDisplayValue('Clean Basic');
    fireEvent.change(
      screen.getByRole('textbox', { name: label('templates.askClaude') }),
      { target: { value: 'add a hint field' } }
    );
    fireEvent.click(
      screen.getByRole('button', { name: label('templates.send') })
    );

    expect(await screen.findByText(hasRefusalText)).toBeInTheDocument();
    expect(screen.queryByText(SERVER_ENGLISH)).toBeNull();
  });

  it('links the refusal to the account page', async () => {
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    await screen.findByDisplayValue('Clean Basic');
    fireEvent.change(
      screen.getByRole('textbox', { name: label('templates.askClaude') }),
      { target: { value: 'add a hint field' } }
    );
    fireEvent.click(
      screen.getByRole('button', { name: label('templates.send') })
    );

    await screen.findByText(hasRefusalText);
    expect(screen.getByRole('link', { name: 'Kontoseite' })).toHaveAttribute(
      'href',
      '/account'
    );
  });

  it('does not offer Try again after the refusal', async () => {
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    await screen.findByDisplayValue('Clean Basic');
    fireEvent.change(
      screen.getByRole('textbox', { name: label('templates.askClaude') }),
      { target: { value: 'add a hint field' } }
    );
    fireEvent.click(
      screen.getByRole('button', { name: label('templates.send') })
    );

    await screen.findByText(hasRefusalText);
    expect(
      screen.queryByRole('button', { name: label('templates.tryAgain') })
    ).toBeNull();
  });
});

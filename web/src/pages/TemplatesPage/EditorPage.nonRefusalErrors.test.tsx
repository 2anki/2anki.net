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

const SERVER_TEXT = 'Server text';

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

const NON_REFUSAL_RESPONSES: Array<[number, Record<string, string>]> = [
  [402, { code: 'ai_credits_exhausted', message: SERVER_TEXT }],
  [409, { code: 'other_conflict', message: SERVER_TEXT }],
  [500, {}],
];

function respondWith(status: number, body: Record<string, string>) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
    )
  );
}

describe('EditorPage AI errors that are not the provider refusal', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(NON_REFUSAL_RESPONSES)(
    'keeps the fixed draft copy for a %i response with body %j',
    async (status, body) => {
      respondWith(status, body);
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

      expect(
        await screen.findByText(label('templates.couldNotGenerateShort'))
      ).toBeInTheDocument();
      expect(screen.queryByText(SERVER_TEXT)).toBeNull();
    }
  );

  it.each(NON_REFUSAL_RESPONSES)(
    'keeps the fixed change copy for a %i response with body %j',
    async (status, body) => {
      respondWith(status, body);
      renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
      await screen.findByDisplayValue('Clean Basic');
      fireEvent.change(
        screen.getByRole('textbox', { name: label('templates.askClaude') }),
        { target: { value: 'add a hint field' } }
      );
      fireEvent.click(
        screen.getByRole('button', { name: label('templates.send') })
      );

      expect(
        await screen.findByText(label('templates.claudeNoResponse'))
      ).toBeInTheDocument();
      expect(screen.queryByText(SERVER_TEXT)).toBeNull();
    }
  );
});

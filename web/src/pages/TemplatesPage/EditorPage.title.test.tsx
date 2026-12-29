import { render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

const syntheticName = 'Qzx synthetic note type';

const syntheticStarter: NoteTypeStarter = {
  id: 'qzx-synthetic',
  name: syntheticName,
  description: 'Qzx synthetic description',
  baseType: 'basic',
  noteType: {
    id: 1,
    name: syntheticName,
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

function renderEditor(path: string) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/templates/edit/:id"
            element={<EditorPage mode="edit" />}
          />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('EditorPage title in edit mode', () => {
  beforeEach(() => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([
      syntheticStarter,
    ]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [],
      hiddenIds: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the note type name out of the document title', async () => {
    renderEditor(`/templates/edit/${syntheticStarter.id}`);
    expect(await screen.findByDisplayValue(syntheticName)).toBeInTheDocument();
    await waitFor(() => {
      expect(document.title).toBe('Edit note type | 2anki');
    });
    expect(document.title).not.toContain(syntheticName);
  });

  it('suppresses the note type description input in recordings', async () => {
    renderEditor(`/templates/edit/${syntheticStarter.id}`);
    const description = await screen.findByDisplayValue(
      'Qzx synthetic description'
    );
    expect(description).toHaveAttribute('data-hj-suppress');
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('EditorPage AI prompt Enter during IME composition', () => {
  let generate: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [],
      hiddenIds: [],
    });
    generate = vi
      .spyOn(templatesApi, 'aiGenerateNoteType')
      .mockResolvedValue({ reply: 'Drafted it.', starter: sampleStarter });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function typePrompt() {
    renderEditor('new', '/templates/new');
    fireEvent.click(await screen.findByRole('button', { name: /Ask Claude/ }));
    const input = await screen.findByRole('textbox', {
      name: 'Describe the note type',
    });
    fireEvent.change(input, { target: { value: 'vocabulary with audio' } });
    return input;
  }

  it('does not draft on an Enter that confirms a composition', async () => {
    const input = await typePrompt();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(generate).not.toHaveBeenCalled();
  });

  it('does not draft on an Enter Safari reports as keyCode 229', async () => {
    const input = await typePrompt();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

    expect(generate).not.toHaveBeenCalled();
  });

  it('drafts on a plain Enter', async () => {
    const input = await typePrompt();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });

    await waitFor(() =>
      expect(generate).toHaveBeenCalledWith('vocabulary with audio')
    );
  });
});

describe('EditorPage Ask Claude Enter during IME composition', () => {
  let modify: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([
      sampleStarter,
    ]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockResolvedValue({
      templates: [sampleStarter],
      hiddenIds: [],
    });
    modify = vi.spyOn(templatesApi, 'aiModifyNoteType').mockResolvedValue({
      reply: 'Switched the body colour to midnight blue.',
      starter: sampleStarter,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function typeInstruction() {
    renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
    await screen.findByDisplayValue('Clean Basic');
    const input = screen.getByRole('textbox', { name: 'Ask Claude' });
    fireEvent.change(input, { target: { value: 'use midnight blue' } });
    return input;
  }

  it('does not send on an Enter that confirms a composition', async () => {
    const input = await typeInstruction();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(modify).not.toHaveBeenCalled();
    expect(input).toHaveValue('use midnight blue');
  });

  it('does not send on an Enter Safari reports as keyCode 229', async () => {
    const input = await typeInstruction();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

    expect(modify).not.toHaveBeenCalled();
    expect(input).toHaveValue('use midnight blue');
  });

  it('sends on a plain Enter', async () => {
    const input = await typeInstruction();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });

    await waitFor(() => expect(modify).toHaveBeenCalledTimes(1));
    expect(modify.mock.calls[0][1]).toBe('use midnight blue');
  });
});

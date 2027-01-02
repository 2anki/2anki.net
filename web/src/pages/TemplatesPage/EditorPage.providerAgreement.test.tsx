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
    data: {
      locals: { owner: 1, patreon: false, subscriber: true },
      aiProviders: { chosen: 'openai' },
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

const AGREE_HEADING = 'AI note types send your request to OpenAI';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function consentRequired(): Response {
  return jsonResponse(
    {
      code: 'consent_required',
      message:
        "You haven't agreed to send this to the AI provider on your account.",
    },
    409
  );
}

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function urlsCalled(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map(([url]) => String(url));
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

async function askToDraft() {
  renderEditor('new', '/templates/new');
  fireEvent.click(await screen.findByRole('button', { name: /Ask AI/ }));
  fireEvent.change(
    await screen.findByRole('textbox', { name: 'Describe the note type' }),
    { target: { value: 'vocabulary with audio' } }
  );
  fireEvent.click(screen.getByRole('button', { name: 'Draft it' }));
}

async function askToChange() {
  renderEditor('edit', `/templates/edit/${sampleStarter.id}`);
  await screen.findByDisplayValue('Clean Basic');
  fireEvent.change(screen.getByRole('textbox', { name: 'Ask AI' }), {
    target: { value: 'add a hint field' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

describe('EditorPage when the person has not agreed to the AI provider on the account', () => {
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('asks to agree to the company on the account when drafting', async () => {
    stubFetch(consentRequired());

    await askToDraft();

    expect(
      await screen.findByRole('heading', { name: AGREE_HEADING })
    ).toBeInTheDocument();
  });

  it('records the agreement and drafts again once the person agrees', async () => {
    const fetchMock = stubFetch(
      consentRequired(),
      jsonResponse({ ok: true }),
      jsonResponse({ starter: { ...sampleStarter, name: 'Audio vocab' } })
    );
    await askToDraft();
    await screen.findByRole('heading', { name: AGREE_HEADING });

    fireEvent.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await waitFor(() =>
      expect(urlsCalled(fetchMock)).toEqual([
        '/api/templates/ai/generate',
        '/api/chat/consent',
        '/api/templates/ai/generate',
      ])
    );
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
      provider: 'openai',
    });
  });

  it('records the agreement and sends the change again once the person agrees', async () => {
    const fetchMock = stubFetch(
      consentRequired(),
      jsonResponse({ ok: true }),
      jsonResponse({
        starter: { ...sampleStarter, name: 'Clean Basic with hint' },
        reply: 'Added a hint field.',
      })
    );
    await askToChange();
    await screen.findByRole('heading', { name: AGREE_HEADING });

    fireEvent.click(screen.getByRole('button', { name: 'Agree and continue' }));

    expect(await screen.findByText('Added a hint field.')).toBeInTheDocument();
    expect(urlsCalled(fetchMock)).toEqual([
      '/api/templates/ai/modify',
      '/api/chat/consent',
      '/api/templates/ai/modify',
    ]);
  });

  it('sends nothing more when the person declines the change', async () => {
    const fetchMock = stubFetch(consentRequired());
    await askToChange();
    await screen.findByRole('heading', { name: AGREE_HEADING });

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: AGREE_HEADING })).toBeNull()
    );
    expect(urlsCalled(fetchMock)).toEqual(['/api/templates/ai/modify']);
  });

  it('gives the instruction back to send again when the person declines the change', async () => {
    const fetchMock = stubFetch(consentRequired(), consentRequired());
    await askToChange();
    await screen.findByRole('heading', { name: AGREE_HEADING });

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Ask AI' })).toHaveValue(
        'add a hint field'
      )
    );
    expect(screen.queryByText('add a hint field')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(
      await screen.findByRole('heading', { name: AGREE_HEADING })
    ).toBeInTheDocument();
    expect(urlsCalled(fetchMock)).toEqual([
      '/api/templates/ai/modify',
      '/api/templates/ai/modify',
    ]);
  });
});

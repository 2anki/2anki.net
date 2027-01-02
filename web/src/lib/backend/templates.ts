import { get, post } from './api';

export interface AnkiCardTemplate {
  name: string;
  ord: number;
  qfmt: string;
  afmt: string;
  bqfmt?: string;
  bafmt?: string;
}

export interface AnkiNoteField {
  name: string;
  ord: number;
}

export interface AnkiNoteType {
  id: number;
  name: string;
  type: number;
  tmpls: AnkiCardTemplate[];
  flds: AnkiNoteField[];
  css: string;
  tags?: string[];
}

export interface NoteTypeStarter {
  id: string;
  name: string;
  description: string;
  baseType: string;
  noteType: AnkiNoteType;
  previewData: Record<string, string>;
  tags: string[];
  source?: { url: string; license: string };
}

export async function getDefaultNoteTypes(): Promise<NoteTypeStarter[]> {
  const payload = await get('/api/templates/defaults');
  return Array.isArray(payload) ? (payload as NoteTypeStarter[]) : [];
}

export async function getOfficialNoteTypes(): Promise<NoteTypeStarter[]> {
  const payload = await get('/api/templates/official');
  return Array.isArray(payload) ? (payload as NoteTypeStarter[]) : [];
}

export async function downloadNoteTypeApkg(
  noteType: AnkiNoteType,
  previewData: Record<string, string>
): Promise<Blob> {
  const response = await post('/api/templates/export', {
    noteType,
    previewData,
  });
  if (!response.ok) {
    const message = await readServerErrorMessage(response);
    throw new Error(
      message ??
        `Failed to export note type: ${response.status} ${response.statusText}`
    );
  }
  return response.blob();
}

async function readServerErrorMessage(
  response: Response
): Promise<string | null> {
  const contentType = response.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) return null;
  try {
    const body = (await response.clone().json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

export interface UserTemplatesPayload {
  templates: NoteTypeStarter[];
  hiddenIds: string[];
}

const EMPTY_USER_PAYLOAD: UserTemplatesPayload = {
  templates: [],
  hiddenIds: [],
};

export async function getUserTemplates(): Promise<UserTemplatesPayload> {
  const payload = await get('/api/templates/user');
  if (!payload || typeof payload !== 'object') {
    return EMPTY_USER_PAYLOAD;
  }
  const data = payload as Partial<UserTemplatesPayload>;
  return {
    templates: Array.isArray(data.templates) ? data.templates : [],
    hiddenIds: Array.isArray(data.hiddenIds) ? data.hiddenIds : [],
  };
}

async function putUserTemplates(payload: UserTemplatesPayload): Promise<void> {
  const response = await fetch('/api/templates/user', {
    method: 'PUT',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const message = await readServerErrorMessage(response);
    throw new Error(
      message ??
        `Failed to save templates: ${response.status} ${response.statusText}`
    );
  }
}

export async function saveUserTemplate(
  template: NoteTypeStarter
): Promise<UserTemplatesPayload> {
  const current = await getUserTemplates();
  const next = current.templates.filter((t) => t.id !== template.id);
  next.push(template);
  const payload = { ...current, templates: next };
  await putUserTemplates(payload);
  return payload;
}

export async function deleteUserTemplate(
  id: string
): Promise<UserTemplatesPayload> {
  const current = await getUserTemplates();
  const payload = {
    ...current,
    templates: current.templates.filter((t) => t.id !== id),
  };
  await putUserTemplates(payload);
  return payload;
}

export interface AIChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AIGenerateResponse {
  reply: string;
  starter: NoteTypeStarter;
}

export async function aiGenerateNoteType(
  prompt: string
): Promise<AIGenerateResponse> {
  const response = await post('/api/templates/ai/generate', { prompt });
  if (!response.ok) throw await aiError(response);
  return response.json();
}

export async function aiModifyNoteType(
  starter: NoteTypeStarter,
  instruction: string,
  history: AIChatMessage[]
): Promise<AIGenerateResponse> {
  const response = await post('/api/templates/ai/modify', {
    starter,
    instruction,
    history,
  });
  if (!response.ok) throw await aiError(response);
  return response.json();
}

interface AiErrorBody {
  message?: unknown;
  error?: unknown;
  code?: unknown;
}

export class NoteTypeAiError extends Error {
  readonly code: string | undefined;

  constructor(message: string, code: string | undefined) {
    super(message);
    this.name = 'NoteTypeAiError';
    this.code = code;
  }
}

export function isAiProviderUnavailable(error: unknown): boolean {
  return (
    error instanceof NoteTypeAiError && error.code === 'ai_provider_unavailable'
  );
}

export function isAiProviderConsentRequired(error: unknown): boolean {
  return error instanceof NoteTypeAiError && error.code === 'consent_required';
}

function fallbackMessageFor(status: number): string {
  if (status >= 500) {
    return 'The AI is briefly unavailable. Try again in a moment.';
  }
  return "The change couldn't be applied. Try rephrasing your request.";
}

function serverMessageFrom(data: AiErrorBody): string | null {
  if (typeof data.message === 'string' && data.message.length > 0) {
    return data.message;
  }
  if (typeof data.error === 'string' && data.error.length > 0) {
    return data.error;
  }
  return null;
}

async function aiError(response: Response): Promise<NoteTypeAiError> {
  let data: AiErrorBody = {};
  try {
    data = (await response.json()) as AiErrorBody;
  } catch {
    // ignore
  }
  const message =
    serverMessageFrom(data) ?? fallbackMessageFor(response.status);
  return new NoteTypeAiError(
    message,
    typeof data.code === 'string' ? data.code : undefined
  );
}

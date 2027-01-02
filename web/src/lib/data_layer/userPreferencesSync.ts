import i18n, { LANGUAGE_STORAGE_KEY } from '../i18n';
import { hasSessionHint } from '../sessionHint';
import { UNAUTHORIZED } from '../backend/http';
import {
  aiSessionProvider,
  isAiSettingForAnotherProvider,
  isUnconfirmedAiSetting,
  keepAccountAiSettingProvider,
} from './aiConsent';

export const CARD_OPTION_KEYS = [
  'deckName',
  'font-size',
  'text-color',
  'text-align',
  'template',
  'toggle-mode',
  'page-emoji',
  'basic_model_name',
  'cloze_model_name',
  'input_model_name',
  'user-instructions',
  'skip-defaults',
  'overlapping-cloze',
  'code-theme',
  'style-changed-at',
  'card-size',
  'card-style',
  'field-mapping',
  'mcq-enabled',
  'mcq-tts-question',
  'mcq-tts-correct-answer',
  'mcq-tts-extra',
  'tts-auto-detect',
  'tts-manual-lang',
  'tts-manual-side',
  'add-notion-link',
  'use-notion-id',
  'all',
  'paragraph',
  'cherry',
  'avocado',
  'tags',
  'section-tags',
  'cloze',
  'cloze-from-toggle-content',
  'promote-nested-cloze',
  'promote-nested-toggles',
  'group-cloze-per-toggle',
  'remove-deck-name-numbering',
  'enable-input',
  'basic-reversed',
  'reversed',
  'no-underline',
  'max-one-toggle-per-card',
  'remove-mp3-links',
  'perserve-newlines',
  'process-pdfs',
  'pdf-extract-text',
  'pdf-page-pairs',
  'download-pdfs',
  'markdown-nested-bullet-points',
  'disable-indented-bullets',
  'image-quiz-html-to-anki',
  'embed-images',
  'claude-ai-flashcards',
  'ai-choice-at',
  'ai-comprehensive',
  'share-files-for-debugging',
] as const;

const PREFERENCES_URL = '/api/users/me/preferences';
export const WORD_LAYOUT_PREFERENCE_KEY = 'word-layout';
const MIGRATE_URL = '/api/users/me/preferences/migrate';
export const ANKI_WEB_ACK_KEY = 'ankify_anki_web_acknowledged';

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let aiChoiceHeldBack = false;

export function cancelPendingSync(): void {
  if (debounceTimer != null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function collectCardOptions(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of CARD_OPTION_KEYS) {
    const value = localStorage.getItem(key);
    if (value != null && !isAiSettingForAnotherProvider(key)) {
      result[key] = value;
    }
  }
  return result;
}

function collectCardOptionsToSync(): Record<string, string> {
  const result = collectCardOptions();
  for (const [key, value] of Object.entries(result)) {
    if (isUnconfirmedAiSetting(key, value)) {
      delete result[key];
      aiChoiceHeldBack = true;
    }
  }
  return result;
}

function collectPreferencesBody(): Record<string, unknown> {
  const cardOptions = collectCardOptionsToSync();
  const theme = localStorage.getItem('2anki-theme');
  const language = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  const body: Record<string, unknown> = {};
  if (Object.keys(cardOptions).length > 0) {
    body.cardOptions = cardOptions;
    const agreedAiProvider = aiSessionProvider();
    if (agreedAiProvider != null) body.agreedAiProvider = agreedAiProvider;
  }
  if (theme != null) {
    body.theme = theme;
  }
  if (language != null) {
    body.language = language;
  }
  return body;
}

function patchPreferences(body: Record<string, unknown>): Promise<Response> {
  return fetch(PREFERENCES_URL, {
    method: 'PATCH',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function scheduleSync(): void {
  cancelPendingSync();
  debounceTimer = setTimeout(async () => {
    debounceTimer = null;
    if (!hasSessionHint()) return;
    const body = collectPreferencesBody();
    if (Object.keys(body).length === 0) return;
    try {
      await patchPreferences(body);
    } catch {
      // silent — next save will retry
    }
  }, 500);
}

export function syncHeldBackAiChoice(): void {
  if (!aiChoiceHeldBack) return;
  aiChoiceHeldBack = false;
  scheduleSync();
}

export async function syncPreferencesNow(): Promise<boolean> {
  cancelPendingSync();
  if (!hasSessionHint()) return true;
  const body = collectPreferencesBody();
  if (Object.keys(body).length === 0) return true;
  try {
    const response = await patchPreferences(body);
    return response.ok || response.status === UNAUTHORIZED;
  } catch {
    return false;
  }
}

export async function acknowledgeAnkiWeb(): Promise<void> {
  try {
    localStorage.setItem(ANKI_WEB_ACK_KEY, 'true');
  } catch {}
  if (!hasSessionHint()) return;
  try {
    await fetch(PREFERENCES_URL, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ankiWebAcknowledgedAt: new Date().toISOString() }),
    });
  } catch {
    // silent — localStorage is already set, server will sync on next login
  }
}

export interface ServerUserPreferences {
  cardOptions: Record<string, string> | null;
  theme: string | null;
  language: string | null;
  ankiWebAcknowledgedAt: string | null;
}

export async function fetchUserPreferences(): Promise<ServerUserPreferences | null> {
  if (!hasSessionHint()) return null;
  try {
    const res = await fetch(PREFERENCES_URL, { credentials: 'include' });
    if (!res.ok) return null;
    return (await res.json()) as ServerUserPreferences;
  } catch {
    return null;
  }
}

export async function hydrateFromServer(): Promise<void> {
  try {
    const res = await fetch(PREFERENCES_URL, { credentials: 'include' });
    if (!res.ok) return;
    const { cardOptions, aiProvider, theme, language, ankiWebAcknowledgedAt } =
      await res.json();
    if (cardOptions != null && typeof cardOptions === 'object') {
      for (const [key, value] of Object.entries(cardOptions)) {
        if (typeof value === 'string' && key !== WORD_LAYOUT_PREFERENCE_KEY) {
          localStorage.setItem(key, value);
          keepAccountAiSettingProvider(key, aiProvider);
        }
      }
    }
    if (typeof theme === 'string') {
      localStorage.setItem('2anki-theme', theme);
    }
    if (typeof language === 'string') {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
      i18n.changeLanguage(language);
    }
    if (typeof ankiWebAcknowledgedAt === 'string') {
      try {
        localStorage.setItem(ANKI_WEB_ACK_KEY, 'true');
      } catch {}
    }
  } catch {
    // silent
  }
}

export async function migrateToServer(): Promise<void> {
  const cardOptions = collectCardOptionsToSync();
  const theme = localStorage.getItem('2anki-theme');
  const language = localStorage.getItem(LANGUAGE_STORAGE_KEY);
  const body: Record<string, unknown> = {};
  if (Object.keys(cardOptions).length > 0) {
    body.cardOptions = cardOptions;
  }
  if (theme != null) {
    body.theme = theme;
  }
  if (language != null) {
    body.language = language;
  }
  try {
    if (localStorage.getItem(ANKI_WEB_ACK_KEY) === 'true') {
      body.ankiWebAcknowledgedAt = new Date().toISOString();
    }
  } catch {}
  if (Object.keys(body).length === 0) return;
  try {
    await fetch(MIGRATE_URL, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // silent
  }
}

export async function saveWordLayoutPreference(value: string): Promise<void> {
  if (!hasSessionHint()) return;
  try {
    await fetch(PREFERENCES_URL, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cardOptions: { [WORD_LAYOUT_PREFERENCE_KEY]: value },
      }),
    });
  } catch {
    // silent, the next save retries
  }
}

export async function fetchWordLayoutPreference(): Promise<string | null> {
  const preferences = await fetchUserPreferences();
  const value = preferences?.cardOptions?.[WORD_LAYOUT_PREFERENCE_KEY];
  return typeof value === 'string' ? value : null;
}

import { useSyncExternalStore } from 'react';
import {
  parseAiProviderId,
  type AiProviderId,
} from '../aiProvider/aiProviders';

export const AI_FLAG_KEY = 'claude-ai-flashcards';
export const IMAGE_QUIZ_KEY = 'image-quiz-html-to-anki';
export const AI_CHOICE_AT_KEY = 'ai-choice-at';
export const AI_SWITCH_MARKER_KEY = 'ai-provider-switch';

const AI_SETTING_KEYS: readonly string[] = [AI_FLAG_KEY, IMAGE_QUIZ_KEY];
const PROVIDER_BEFORE_IDS_WERE_KEPT: AiProviderId = 'anthropic';
const PROVIDER_NAMED_WITHOUT_A_SESSION: AiProviderId = 'anthropic';

let sessionProvider: AiProviderId | null = null;
let lastNamedProvider: AiProviderId | null = null;
const markerListeners = new Set<() => void>();

const providerKeyOf = (key: string): string => `${key}-provider`;

export function unixSecondsNow(): string {
  return String(Math.floor(Date.now() / 1000));
}

export function aiSessionProvider(): AiProviderId | null {
  return sessionProvider;
}

export function aiSwitchMarker(): string | null {
  return globalThis.localStorage?.getItem(AI_SWITCH_MARKER_KEY) ?? null;
}

export function markAiSwitch(): void {
  globalThis.localStorage?.setItem(AI_SWITCH_MARKER_KEY, crypto.randomUUID());
  for (const notify of markerListeners) notify();
}

function subscribeToMarker(notify: () => void): () => void {
  markerListeners.add(notify);
  return () => markerListeners.delete(notify);
}

export function useAiSwitchMarker(): string | null {
  return useSyncExternalStore(
    subscribeToMarker,
    aiSwitchMarker,
    aiSwitchMarker
  );
}

export function rememberAiSettingProvider(key: string): void {
  if (!AI_SETTING_KEYS.includes(key)) return;
  if (sessionProvider == null) {
    globalThis.localStorage?.removeItem(providerKeyOf(key));
  } else {
    globalThis.localStorage?.setItem(providerKeyOf(key), sessionProvider);
  }
}

// The account's own setting is for the provider stored beside it: the server
// turns the setting off whenever that provider changes.
export function keepAccountAiSettingProvider(
  key: string,
  accountProvider: unknown
): void {
  if (!AI_SETTING_KEYS.includes(key)) return;
  globalThis.localStorage?.setItem(
    providerKeyOf(key),
    parseAiProviderId(accountProvider) ?? PROVIDER_BEFORE_IDS_WERE_KEPT
  );
}

export function isAiSettingForAnotherProvider(key: string): boolean {
  if (!AI_SETTING_KEYS.includes(key)) return false;
  const chosenFor =
    globalThis.localStorage?.getItem(providerKeyOf(key)) ??
    PROVIDER_BEFORE_IDS_WERE_KEPT;
  return chosenFor !== (sessionProvider ?? PROVIDER_NAMED_WITHOUT_A_SESSION);
}

export function isUnconfirmedAiSetting(key: string, value: string): boolean {
  return (
    sessionProvider == null && value === 'true' && AI_SETTING_KEYS.includes(key)
  );
}

export function storedCardSetting(key: string): string | null {
  const value = globalThis.localStorage?.getItem(key) ?? null;
  return value === 'true' && isAiSettingForAnotherProvider(key)
    ? 'false'
    : value;
}

export function noteSessionAiProvider(provider: AiProviderId): void {
  const switched = lastNamedProvider != null && lastNamedProvider !== provider;
  sessionProvider = provider;
  lastNamedProvider = provider;
  const storage = globalThis.localStorage;
  const stale = AI_SETTING_KEYS.filter(
    (key) =>
      storage?.getItem(key) === 'true' && isAiSettingForAnotherProvider(key)
  );
  for (const key of stale) storage?.setItem(key, 'false');
  if (stale.length > 0) storage?.setItem(AI_CHOICE_AT_KEY, unixSecondsNow());
  if (switched || stale.length > 0) markAiSwitch();
}

export function forgetSessionAiProvider(): void {
  sessionProvider = null;
}

export function resetSessionAiProviderForTests(): void {
  sessionProvider = null;
  lastNamedProvider = null;
}

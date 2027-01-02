import {
  AI_CHOICE_AT_KEY,
  AI_FLAG_KEY,
  IMAGE_QUIZ_KEY,
  markAiSwitch,
  storedCardSetting,
  unixSecondsNow,
} from './aiConsent';
import { saveValueInLocalStorage } from './saveValueInLocalStorage';

export { AI_CHOICE_AT_KEY, AI_FLAG_KEY } from './aiConsent';

export function recordAiChoice(): void {
  saveValueInLocalStorage(AI_CHOICE_AT_KEY, unixSecondsNow(), null);
}

export function hasRecordedAiChoice(): boolean {
  const recorded = globalThis.localStorage?.getItem(AI_CHOICE_AT_KEY);
  return recorded != null && recorded !== '';
}

// The server turned the account's own copy off when it saved the new provider.
export function turnOffUploadAi(): void {
  saveValueInLocalStorage(AI_FLAG_KEY, 'false', null);
  saveValueInLocalStorage(IMAGE_QUIZ_KEY, 'false', null);
  recordAiChoice();
  markAiSwitch();
}

export function applyStoredAiChoice(formData: FormData): void {
  for (const key of [AI_FLAG_KEY, IMAGE_QUIZ_KEY, AI_CHOICE_AT_KEY]) {
    const stored = storedCardSetting(key);
    if (stored == null) formData.delete(key);
    else formData.set(key, stored);
  }
}

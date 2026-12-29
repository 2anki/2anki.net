import type { CardEditState } from './cardEditTypes';

const draftsByUploadKey = new Map<string, Map<number, CardEditState>>();

export function savedEditDraft(
  uploadKey: string | undefined
): Map<number, CardEditState> {
  if (uploadKey == null) return new Map();
  return draftsByUploadKey.get(uploadKey) ?? new Map();
}

export function keepEditDraft(
  uploadKey: string | undefined,
  edits: Map<number, CardEditState>
): void {
  if (uploadKey == null) return;
  if (edits.size === 0) {
    draftsByUploadKey.delete(uploadKey);
  } else {
    draftsByUploadKey.set(uploadKey, edits);
  }
}

export function forgetEditDrafts(): void {
  draftsByUploadKey.clear();
}

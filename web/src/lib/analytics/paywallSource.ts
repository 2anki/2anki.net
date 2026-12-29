export const PAYWALL_SOURCES: ReadonlySet<string> = new Set([
  'limit-wall',
  'downloads-limit',
  'card-limit-partial',
  'upload-partial',
  'upload-throwaway-hint',
  'truncated-conversion',
  'mindmap-limit',
  'note-type-ai-paywall',
  'chat-paywall',
]);

export const OTHER_PAYWALL_SOURCE = 'other';

export function readPaywallSource(source: string | null): string | null {
  if (source == null || source === '') {
    return null;
  }
  return PAYWALL_SOURCES.has(source) ? source : OTHER_PAYWALL_SOURCE;
}

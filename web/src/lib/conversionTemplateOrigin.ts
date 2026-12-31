// The /official endpoint also serves community designs. Keep their original
// IDs so saved links, hidden templates and editor lookups still work.
const communityIds = new Set([
  'official-abhiyan-basic',
  'official-abhiyan-cloze',
]);

export function conversionTemplateOrigin(id: string): 'official' | 'community' {
  return communityIds.has(id) ? 'community' : 'official';
}

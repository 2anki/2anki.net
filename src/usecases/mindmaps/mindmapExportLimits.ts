// A tree of n nodes exports at most n cards, so the note limit only binds a map
// whose links give a node several parents, or one that repeats a link: the
// cloze paths of such a map can double with every layer. The character limit
// also binds an uploaded outline whose long labels repeat on many cards; the
// upload then says how many cards it left out. The largest maps a plan can
// save (250 nodes, or a 1 MB body) export well under both.
export const MAX_MINDMAP_NOTES = 10_000;
export const MAX_MINDMAP_EXPORT_CHARS = 20_000_000;
// The markmap card carries its tree as nested JSON, which JSON.stringify and
// the card's renderer both walk recursively; past a few thousand levels the
// stack runs out. No drawn map comes near a thousand.
export const MAX_MARKMAP_DEPTH = 1_000;

export function warnMindmapExportCut(cardType: string, notes: number): void {
  console.warn('[mindmap] export cut at the card limit', {
    cardType,
    notes,
    maxNotes: MAX_MINDMAP_NOTES,
    maxChars: MAX_MINDMAP_EXPORT_CHARS,
  });
}

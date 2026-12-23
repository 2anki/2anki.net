import Note from '../../lib/parser/Note';
import { markdownToInlineHTML } from '../../lib/markdown';
import { escapeAttribute } from '../../lib/notion-render/escape';
import { MindmapData } from './MindmapData';

// guidHtml is the side as decks exported before attribute escaping built it;
// create_deck keys the note id on the front's, so re-imports update in place.
interface NodeSide {
  html: string;
  guidHtml: string;
  media: string | null;
}

function buildNodeBack(
  label: string,
  imageUrl: string | undefined,
  filenameMap: Record<string, string>
): NodeSide {
  const labelHtml = markdownToInlineHTML(label);
  const plain = { html: labelHtml, guidHtml: labelHtml, media: null };
  if (imageUrl == null) return plain;
  const filename = imageUrl.split('/').pop() ?? '';
  const mapped = filenameMap[filename];
  if (mapped == null) return plain;
  const style = 'style="max-width:100%;height:auto;"';
  const withLabel = (imgTag: string) =>
    labelHtml.length > 0 ? `${imgTag}<br>${labelHtml}` : imgTag;
  return {
    html: withLabel(
      `<img src="${escapeAttribute(mapped)}" alt="${escapeAttribute(label)}" ${style}>`
    ),
    guidHtml: withLabel(`<img src="${mapped}" alt="${label}" ${style}>`),
    media: mapped,
  };
}

export function mindmapToNotes(
  data: MindmapData,
  filenameMap: Record<string, string> = {}
): Note[] {
  const nodeMap = new Map(data.nodes.map((n) => [n.id, n]));

  const notes: Note[] = [];
  for (const edge of data.edges) {
    const parentNode = nodeMap.get(edge.source);
    const childNode = nodeMap.get(edge.target);
    if (parentNode == null || childNode == null) continue;

    const front = buildNodeBack(
      parentNode.label,
      parentNode.image?.url ?? undefined,
      filenameMap
    );
    const back = buildNodeBack(
      childNode.label,
      childNode.image?.url ?? undefined,
      filenameMap
    );

    const note = new Note(front.html, back.html);
    if (front.guidHtml !== front.html) note.guidFront = front.guidHtml;
    const media = [front.media, back.media].filter(
      (m): m is string => m != null
    );
    if (media.length > 0) note.media = media;
    notes.push(note);
  }
  return notes;
}

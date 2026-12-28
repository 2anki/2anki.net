import Note from '../../lib/parser/Note';
import { mindmapLabelHtml } from './mindmapLabelHtml';
import { escapeAttribute } from '../../lib/notion-render/escape';
import { MindmapData } from './MindmapData';
import {
  MAX_MINDMAP_EXPORT_CHARS,
  MAX_MINDMAP_NOTES,
  warnMindmapExportCut,
} from './mindmapExportLimits';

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
  const labelHtml = mindmapLabelHtml(label);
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

function someNodeHasSeveralParents(edges: MindmapData['edges']): boolean {
  const targets = new Set<string>();
  for (const edge of edges) {
    if (targets.has(edge.target)) return true;
    targets.add(edge.target);
  }
  return false;
}

export function countMindmapLinks(data: MindmapData): number {
  const ids = new Set(data.nodes.map((n) => n.id));
  return data.edges.filter((e) => ids.has(e.source) && ids.has(e.target))
    .length;
}

export function mindmapToNotes(
  data: MindmapData,
  filenameMap: Record<string, string> = {}
): Note[] {
  const nodeMap = new Map(data.nodes.map((n) => [n.id, n]));

  const sides = new Map<string, NodeSide>();
  const sideOf = (node: MindmapData['nodes'][number]): NodeSide => {
    let side = sides.get(node.id);
    if (side == null) {
      side = buildNodeBack(
        node.label,
        node.image?.url ?? undefined,
        filenameMap
      );
      sides.set(node.id, side);
    }
    return side;
  };

  const noteLimit = someNodeHasSeveralParents(data.edges)
    ? MAX_MINDMAP_NOTES
    : Infinity;
  const notes: Note[] = [];
  let chars = 0;
  for (const edge of data.edges) {
    const parentNode = nodeMap.get(edge.source);
    const childNode = nodeMap.get(edge.target);
    if (parentNode == null || childNode == null) continue;

    const front = sideOf(parentNode);
    const back = sideOf(childNode);
    const noteChars = front.html.length + back.html.length;
    if (
      notes.length === noteLimit ||
      chars + noteChars > MAX_MINDMAP_EXPORT_CHARS
    ) {
      warnMindmapExportCut('basic', notes.length);
      return notes;
    }
    chars += noteChars;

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

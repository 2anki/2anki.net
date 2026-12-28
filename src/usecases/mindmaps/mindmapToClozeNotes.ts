import Note from '../../lib/parser/Note';
import { mindmapLabelHtml } from './mindmapLabelHtml';
import { escapeAttribute } from '../../lib/notion-render/escape';
import { MindmapData } from './MindmapData';
import { buildChildMap, findRootIds } from './mindmapGraph';
import {
  MAX_MINDMAP_EXPORT_CHARS,
  MAX_MINDMAP_NOTES,
  warnMindmapExportCut,
} from './mindmapExportLimits';

function* pathsFrom(
  root: string,
  childMap: Map<string, string[]>
): Generator<string[]> {
  const path = [root];
  const onPath = new Set(path);
  const nextChild = [0];
  const descended = [false];
  while (path.length > 0) {
    const depth = path.length - 1;
    const children = childMap.get(path[depth]) ?? [];
    let child: string | undefined;
    while (nextChild[depth] < children.length && child == null) {
      const candidate = children[nextChild[depth]++];
      if (!onPath.has(candidate)) child = candidate;
    }
    if (child != null) {
      descended[depth] = true;
      path.push(child);
      onPath.add(child);
      nextChild.push(0);
      descended.push(false);
      continue;
    }
    if (!descended[depth]) yield [...path];
    onPath.delete(path.pop() as string);
    nextChild.pop();
    descended.pop();
  }
}

// guidHtml is the front as decks exported before attribute escaping built it;
// create_deck keys the note id on it so re-imports update instead of duplicate.
interface NodeLabel {
  html: string;
  guidHtml: string;
}

function nodeLabel(
  id: string,
  labelMap: Map<string, string>,
  imageUrlMap: Map<string, string | undefined>,
  filenameMap: Record<string, string>
): NodeLabel {
  const label = labelMap.get(id) ?? id;
  const labelHtml = mindmapLabelHtml(label);
  const imageUrl = imageUrlMap.get(id);
  if (imageUrl == null) return { html: labelHtml, guidHtml: labelHtml };
  const filename = imageUrl.split('/').pop() ?? '';
  const mapped = filenameMap[filename];
  if (mapped == null) return { html: labelHtml, guidHtml: labelHtml };
  const labelSuffix = labelHtml.length > 0 ? `<br>${labelHtml}` : '';
  const style = 'style="max-width:100%;height:auto;"';
  return {
    html: `<img src="${escapeAttribute(mapped)}" alt="${escapeAttribute(label)}" ${style}>${labelSuffix}`,
    guidHtml: `<img src="${mapped}" alt="${label}" ${style}>${labelSuffix}`,
  };
}

function clozeFront(labels: string[]): string {
  return labels
    .map((label, index) => {
      const isLeaf = index === labels.length - 1;
      const clozed = !isLeaf || labels.length === 1;
      return clozed ? `{{c${index + 1}::${label}}}` : label;
    })
    .join(' → ');
}

export function mindmapToClozeNotes(
  data: MindmapData,
  filenameMap: Record<string, string> = {}
): Note[] {
  if (data.nodes.length === 0) {
    return [];
  }

  const labelMap = new Map<string, string>(
    data.nodes.map((n) => [n.id, n.label])
  );
  const imageUrlMap = new Map<string, string | undefined>(
    data.nodes.map((n) => [n.id, n.image?.url ?? undefined])
  );
  const childMap = buildChildMap(data);
  const roots = findRootIds(data);

  const labels = new Map<string, NodeLabel>();
  const labelOf = (id: string): NodeLabel => {
    let label = labels.get(id);
    if (label == null) {
      label = nodeLabel(id, labelMap, imageUrlMap, filenameMap);
      labels.set(id, label);
    }
    return label;
  };

  const notes: Note[] = [];
  let chars = 0;
  for (const root of roots) {
    for (const path of pathsFrom(root, childMap)) {
      const pathLabels = path.map(labelOf);
      const front = clozeFront(pathLabels.map((label) => label.html));
      if (
        notes.length === MAX_MINDMAP_NOTES ||
        chars + front.length > MAX_MINDMAP_EXPORT_CHARS
      ) {
        warnMindmapExportCut('cloze', notes.length);
        return notes;
      }
      chars += front.length;
      notes.push(clozeNote(path, front, pathLabels, imageUrlMap, filenameMap));
    }
  }
  return notes;
}

function clozeNote(
  path: string[],
  front: string,
  pathLabels: NodeLabel[],
  imageUrlMap: Map<string, string | undefined>,
  filenameMap: Record<string, string>
): Note {
  const guidFront = clozeFront(pathLabels.map((label) => label.guidHtml));
  const note = new Note(front, '');
  note.cloze = true;
  if (guidFront !== front) note.guidFront = guidFront;
  const media = path
    .map((id) => imageUrlMap.get(id))
    .map((url) =>
      url == null ? null : filenameMap[url.split('/').pop() ?? '']
    )
    .filter((m): m is string => m != null);
  if (media.length > 0) note.media = media;
  return note;
}

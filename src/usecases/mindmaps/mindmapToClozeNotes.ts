import Note from '../../lib/parser/Note';
import { markdownToInlineHTML } from '../../lib/markdown';
import { escapeAttribute } from '../../lib/notion-render/escape';
import { MindmapData } from './MindmapData';
import { buildChildMap, findRootIds } from './mindmapGraph';

function collectPaths(
  nodeId: string,
  childMap: Map<string, string[]>,
  currentPath: string[]
): string[][] {
  const path = [...currentPath, nodeId];
  const onPath = new Set(path);
  const children = (childMap.get(nodeId) ?? []).filter(
    (childId) => !onPath.has(childId)
  );
  if (children.length === 0) {
    return [path];
  }
  return children.flatMap((childId) => collectPaths(childId, childMap, path));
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
  const labelHtml = markdownToInlineHTML(label);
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

  const allPaths = roots.flatMap((root) => collectPaths(root, childMap, []));

  return allPaths.map((path) => {
    const labels = path.map((id) =>
      nodeLabel(id, labelMap, imageUrlMap, filenameMap)
    );
    const front = clozeFront(labels.map((label) => label.html));
    const guidFront = clozeFront(labels.map((label) => label.guidHtml));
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
  });
}

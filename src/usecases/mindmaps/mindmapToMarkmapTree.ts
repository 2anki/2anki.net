import { MindmapData } from './MindmapData';
import { escapeAttribute, escapeHtml } from '../../lib/notion-render/escape';
import { buildChildMap, findRootIds } from './mindmapGraph';
import {
  MAX_MARKMAP_DEPTH,
  MAX_MINDMAP_EXPORT_CHARS,
  MAX_MINDMAP_NOTES,
  warnMindmapExportCut,
} from './mindmapExportLimits';

export interface MarkmapTreeNode {
  content: string;
  children: MarkmapTreeNode[];
  payload?: { fold?: number };
}

function buildNodeContent(
  nodeId: string,
  labelMap: Map<string, string>,
  imageUrlMap: Map<string, string | undefined>,
  filenameMap: Record<string, string>
): string {
  const label = labelMap.get(nodeId) ?? nodeId;
  const imageUrl = imageUrlMap.get(nodeId);
  if (imageUrl == null) return escapeHtml(label);

  const filename = imageUrl.split('/').pop() ?? '';
  const mapped = filenameMap[filename];
  if (mapped == null) return escapeHtml(label);

  const imgTag = `<img src="${escapeAttribute(mapped)}" alt="${escapeAttribute(label)}" style="max-width:100%;height:auto;">`;
  return label.length > 0 ? `${imgTag}<br>${escapeHtml(label)}` : imgTag;
}

interface OpenNode {
  id: string;
  node: MarkmapTreeNode;
  childIds: string[];
  nextChild: number;
}

// A node with several parents is expanded under the first and drawn as a leaf
// under the rest, so the drawing grows with the links, not with the paths
// through them. A child already on the path is skipped, which ends a cycle; a
// node's link to itself is drawn once as a leaf.
function buildForest(
  rootIds: string[],
  childMap: Map<string, string[]>,
  contentOf: (id: string) => string
): MarkmapTreeNode[] {
  const forest: MarkmapTreeNode[] = [];
  const expanded = new Set<string>();
  const onPath = new Set<string>();
  const stack: OpenNode[] = [];
  let drawn = 0;
  let chars = 0;
  let cutAtDepth = false;

  const draw = (id: string, siblings: MarkmapTreeNode[]): boolean => {
    const content = contentOf(id);
    if (
      drawn === MAX_MINDMAP_NOTES ||
      chars + content.length > MAX_MINDMAP_EXPORT_CHARS
    ) {
      warnMindmapExportCut('markmap', drawn);
      return false;
    }
    drawn += 1;
    chars += content.length;
    const node: MarkmapTreeNode = { content, children: [] };
    siblings.push(node);
    if (stack.length === MAX_MARKMAP_DEPTH - 1) {
      if (!cutAtDepth && (childMap.get(id) ?? []).length > 0) {
        cutAtDepth = true;
        warnMindmapExportCut('markmap', drawn);
      }
    } else if (!expanded.has(id)) {
      expanded.add(id);
      onPath.add(id);
      stack.push({ id, node, childIds: childMap.get(id) ?? [], nextChild: 0 });
    }
    return true;
  };

  for (const rootId of rootIds) {
    if (!draw(rootId, forest)) return forest;
    while (stack.length > 0) {
      const open = stack[stack.length - 1];
      if (open.nextChild === open.childIds.length) {
        onPath.delete(open.id);
        stack.pop();
        continue;
      }
      const childId = open.childIds[open.nextChild++];
      const isAncestor = childId !== open.id && onPath.has(childId);
      if (!isAncestor && !draw(childId, open.node.children)) return forest;
    }
  }
  return forest;
}

export function mindmapToMarkmapTree(
  data: MindmapData,
  filenameMap: Record<string, string> = {}
): MarkmapTreeNode | null {
  if (data.nodes.length === 0) {
    return null;
  }

  const labelMap = new Map<string, string>(
    data.nodes.map((n) => [n.id, n.label])
  );
  const imageUrlMap = new Map<string, string | undefined>(
    data.nodes.map((n) => [n.id, n.image?.url ?? undefined])
  );
  const childMap = buildChildMap(data);
  const rootIds = findRootIds(data);

  const contents = new Map<string, string>();
  const contentOf = (id: string): string => {
    let content = contents.get(id);
    if (content == null) {
      content = buildNodeContent(id, labelMap, imageUrlMap, filenameMap);
      contents.set(id, content);
    }
    return content;
  };
  const rootTrees = buildForest(rootIds, childMap, contentOf);

  if (rootTrees.length === 1) {
    return rootTrees[0];
  }
  return { content: '', children: rootTrees };
}

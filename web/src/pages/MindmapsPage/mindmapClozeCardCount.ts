// Mirrors the server's cloze export (src/usecases/mindmaps/mindmapToClozeNotes.ts):
// one note per path from a root, a card per cloze on it, and the same note cap.
const MAX_MINDMAP_NOTES = 10_000;

interface GraphNode {
  id: string;
}

interface GraphEdge {
  source: string;
  target: string;
}

function childMapOf(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[]
): Map<string, string[]> {
  const childMap = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const edge of edges) childMap.get(edge.source)?.push(edge.target);
  return childMap;
}

function* pathLengthsFrom(
  root: string,
  childMap: Map<string, string[]>
): Generator<number> {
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
    if (!descended[depth]) yield path.length;
    onPath.delete(path.pop() as string);
    nextChild.pop();
    descended.pop();
  }
}

export function mindmapClozeCardCount(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[]
): number {
  const childMap = childMapOf(nodes, edges);
  const hasParent = new Set(edges.map((e) => e.target));
  const roots = nodes.map((n) => n.id).filter((id) => !hasParent.has(id));
  let notes = 0;
  let cards = 0;
  for (const root of roots) {
    for (const length of pathLengthsFrom(root, childMap)) {
      if (notes === MAX_MINDMAP_NOTES) return cards;
      notes += 1;
      cards += Math.max(1, length - 1);
    }
  }
  return cards;
}

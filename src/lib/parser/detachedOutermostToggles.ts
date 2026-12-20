import type { AnyNode, Element } from 'domhandler';

interface Placement {
  top: AnyNode;
  hasListedAncestor: boolean;
}

export function detachedOutermostToggles(
  documentRoot: AnyNode,
  toggles: Element[]
): Element[] {
  const listed = new Set<AnyNode>(toggles);
  const placements = new Map<AnyNode, Placement>();

  const placementOf = (node: AnyNode): Placement => {
    const path: AnyNode[] = [];
    let current: AnyNode | null = node;
    while (current != null && !placements.has(current)) {
      path.push(current);
      current = current.parent;
    }
    let above: Placement | undefined =
      current == null ? undefined : placements.get(current);
    let aboveNode: AnyNode | null = current;
    for (let index = path.length - 1; index >= 0; index--) {
      const step = path[index];
      const placement: Placement =
        above == null || aboveNode == null
          ? { top: step, hasListedAncestor: false }
          : {
              top: above.top,
              hasListedAncestor:
                above.hasListedAncestor || listed.has(aboveNode),
            };
      placements.set(step, placement);
      above = placement;
      aboveNode = step;
    }
    return placements.get(node) as Placement;
  };

  return toggles.filter((toggle) => {
    const placement = placementOf(toggle);
    return placement.top !== documentRoot && !placement.hasListedAncestor;
  });
}

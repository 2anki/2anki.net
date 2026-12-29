import { describe, expect, it } from 'vitest';

import { mindmapClozeCardCount } from './mindmapClozeCardCount';

function graph(ids: string[], links: Array<[string, string]>) {
  return {
    nodes: ids.map((id) => ({ id })),
    edges: links.map(([source, target]) => ({ source, target })),
  };
}

describe('mindmapClozeCardCount', () => {
  it.each([
    ['an empty map', graph([], []), 0],
    ['an isolated node', graph(['A'], []), 1],
    [
      'a simple chain',
      graph(
        ['A', 'B', 'C'],
        [
          ['A', 'B'],
          ['B', 'C'],
        ]
      ),
      2,
    ],
    [
      'a shared leaf reached by two paths',
      graph(
        ['A', 'B', 'C', 'D'],
        [
          ['A', 'B'],
          ['A', 'C'],
          ['B', 'D'],
          ['C', 'D'],
        ]
      ),
      4,
    ],
    [
      'a chain beside an isolated node',
      graph(['A', 'B', 'Z'], [['A', 'B']]),
      2,
    ],
    [
      'a link back to the root',
      graph(
        ['A', 'B'],
        [
          ['A', 'B'],
          ['B', 'A'],
        ]
      ),
      0,
    ],
  ])('counts one card per cloze for %s', (_label, data, expected) => {
    const { nodes, edges } = data;
    expect(mindmapClozeCardCount(nodes, edges)).toBe(expected);
  });

  it('stops counting at the note limit the export applies', () => {
    const layers = 20;
    const ids = ['root'];
    const links: Array<[string, string]> = [];
    let previous = ['root'];
    for (let layer = 0; layer < layers; layer++) {
      const next = [`l${layer}a`, `l${layer}b`];
      ids.push(...next);
      for (const from of previous) {
        for (const to of next) links.push([from, to]);
      }
      previous = next;
    }
    const { nodes, edges } = graph(ids, links);

    expect(mindmapClozeCardCount(nodes, edges)).toBe(10_000 * layers);
  });
});

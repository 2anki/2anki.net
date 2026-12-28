import { vi, type MockedFunction } from 'vitest';

import * as labelHtml from './mindmapLabelHtml';
import { MAX_MARKDOWN_LABEL_CHARS } from './mindmapLabelHtml';
import { MindmapData } from './MindmapData';
import {
  MAX_MARKMAP_DEPTH,
  MAX_MINDMAP_EXPORT_CHARS,
  MAX_MINDMAP_NOTES,
} from './mindmapExportLimits';
import { mindmapToClozeNotes } from './mindmapToClozeNotes';
import { mindmapToMarkmapHtml } from './mindmapToMarkmapHtml';
import { MarkmapTreeNode, mindmapToMarkmapTree } from './mindmapToMarkmapTree';
import { mindmapToNotes } from './mindmapToNotes';

vi.mock('./mindmapLabelHtml', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mindmapLabelHtml')>();
  return { ...actual, mindmapLabelHtml: vi.fn(actual.mindmapLabelHtml) };
});

const labelSpy = labelHtml.mindmapLabelHtml as MockedFunction<
  typeof labelHtml.mindmapLabelHtml
>;

const LONG_LABEL = 'x'.repeat(MAX_MARKDOWN_LABEL_CHARS + 1);

function star(leaves: number): MindmapData {
  return {
    nodes: [
      { id: 'root', label: 'Root' },
      { id: 'hub', label: 'Hub' },
      ...Array.from({ length: leaves }, (_, i) => ({
        id: `leaf-${i}`,
        label: `Leaf ${i}`,
      })),
    ],
    edges: [
      { source: 'root', target: 'hub' },
      ...Array.from({ length: leaves }, (_, i) => ({
        source: 'hub',
        target: `leaf-${i}`,
      })),
    ],
  };
}

function lattice(layers: number): MindmapData {
  const nodes = [{ id: 'root', label: 'Root' }];
  const edges = [];
  let previous = ['root'];
  for (let layer = 0; layer < layers; layer++) {
    const current = [`${layer}-a`, `${layer}-b`];
    for (const id of current) nodes.push({ id, label: id });
    for (const source of previous) {
      for (const target of current) edges.push({ source, target });
    }
    previous = current;
  }
  return { nodes, edges };
}

function chain(length: number, label: (i: number) => string): MindmapData {
  return {
    nodes: Array.from({ length }, (_, i) => ({ id: `n${i}`, label: label(i) })),
    edges: Array.from({ length: length - 1 }, (_, i) => ({
      source: `n${i}`,
      target: `n${i + 1}`,
    })),
  };
}

function totalChars(notes: { name: string; back: string }[]): number {
  return notes.reduce(
    (sum, note) => sum + note.name.length + note.back.length,
    0
  );
}

function drawn(tree: MarkmapTreeNode | null): MarkmapTreeNode[] {
  const nodes: MarkmapTreeNode[] = [];
  const pending = tree == null ? [] : [tree];
  while (pending.length > 0) {
    const node = pending.pop() as MarkmapTreeNode;
    nodes.push(node);
    pending.push(...node.children);
  }
  return nodes;
}

beforeEach(() => {
  labelSpy.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('mindmapToClozeNotes bounds', () => {
  it('renders each node label once however many paths pass through it', () => {
    const notes = mindmapToClozeNotes(star(5));

    expect(notes).toHaveLength(5);
    expect(labelSpy).toHaveBeenCalledTimes(7);
  });

  it('stops at the note limit on a map whose links multiply its paths', () => {
    const notes = mindmapToClozeNotes(lattice(40));

    expect(notes).toHaveLength(MAX_MINDMAP_NOTES);
  });

  it('stops before the fronts pass the character limit', () => {
    const data = chain(1_000, () => LONG_LABEL);
    const tip = data.nodes[data.nodes.length - 1].id;
    for (let i = 0; i < 50; i++) {
      data.nodes.push({ id: `leaf-${i}`, label: `Leaf ${i}` });
      data.edges.push({ source: tip, target: `leaf-${i}` });
    }

    const notes = mindmapToClozeNotes(data);

    expect(notes.length).toBe(
      Math.floor(MAX_MINDMAP_EXPORT_CHARS / notes[0].name.length)
    );
    expect(totalChars(notes)).toBeLessThanOrEqual(MAX_MINDMAP_EXPORT_CHARS);
  });

  it('reads a chain deeper than the call stack goes', () => {
    const notes = mindmapToClozeNotes(chain(20_000, (i) => `n${i}`));

    expect(notes).toHaveLength(1);
    expect(notes[0].name.endsWith(' → n19999')).toBe(true);
  }, 15_000);
});

describe('mindmapToNotes bounds', () => {
  it('renders each node label once however many links it has', () => {
    const notes = mindmapToNotes(star(5));

    expect(notes).toHaveLength(6);
    expect(labelSpy).toHaveBeenCalledTimes(7);
  });

  it('stops at the note limit on a map that repeats one link', () => {
    const notes = mindmapToNotes({
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      edges: Array.from({ length: MAX_MINDMAP_NOTES * 2 }, () => ({
        source: 'a',
        target: 'b',
      })),
    });

    expect(notes).toHaveLength(MAX_MINDMAP_NOTES);
  });

  it('stops before the cards pass the character limit', () => {
    const notes = mindmapToNotes({
      nodes: [
        { id: 'a', label: LONG_LABEL },
        { id: 'b', label: LONG_LABEL },
      ],
      edges: Array.from({ length: MAX_MINDMAP_NOTES }, () => ({
        source: 'a',
        target: 'b',
      })),
    });

    const perNote = notes[0].name.length + notes[0].back.length;
    expect(notes).toHaveLength(Math.floor(MAX_MINDMAP_EXPORT_CHARS / perNote));
    expect(totalChars(notes)).toBeLessThanOrEqual(MAX_MINDMAP_EXPORT_CHARS);
  });
});

describe('mindmapToMarkmapTree bounds', () => {
  it('expands a node with several parents once and draws it as a leaf after', () => {
    const data = lattice(16);

    const nodes = drawn(mindmapToMarkmapTree(data));

    expect(nodes).toHaveLength(1 + data.edges.length);
    const expanded = nodes.filter((node) => node.children.length > 0);
    expect(new Set(expanded.map((node) => node.content)).size).toBe(
      expanded.length
    );
  });

  it('stops at the node limit on a map that repeats one link', () => {
    const nodes = drawn(
      mindmapToMarkmapTree({
        nodes: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        edges: Array.from({ length: MAX_MINDMAP_NOTES * 2 }, () => ({
          source: 'a',
          target: 'b',
        })),
      })
    );

    expect(nodes).toHaveLength(MAX_MINDMAP_NOTES);
  });

  it('stops before the drawn labels pass the character limit', () => {
    const label = 'y'.repeat(5_000);
    const nodes = drawn(
      mindmapToMarkmapTree({
        nodes: [
          { id: 'a', label: 'A' },
          { id: 'b', label },
        ],
        edges: Array.from({ length: MAX_MINDMAP_NOTES - 1 }, () => ({
          source: 'a',
          target: 'b',
        })),
      })
    );

    const chars = nodes.reduce((sum, node) => sum + node.content.length, 0);
    expect(chars).toBeLessThanOrEqual(MAX_MINDMAP_EXPORT_CHARS);
    expect(chars + label.length).toBeGreaterThan(MAX_MINDMAP_EXPORT_CHARS);
  });

  it('draws a chain deeper than the call stack goes down to the depth limit', () => {
    const html = mindmapToMarkmapHtml(
      chain(20_000, (i) => `n${i}`),
      'Chain'
    );

    expect(html).toContain(`"content":"n${MAX_MARKMAP_DEPTH - 1}"`);
    expect(html).not.toContain(`"content":"n${MAX_MARKMAP_DEPTH}"`);
  }, 15_000);
});

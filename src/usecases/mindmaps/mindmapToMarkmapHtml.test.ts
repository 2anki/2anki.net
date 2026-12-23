import { vi } from 'vitest';
import fs from 'node:fs';
import * as cheerio from 'cheerio';
import { mindmapToMarkmapHtml } from './mindmapToMarkmapHtml';

const fiveNodeTree = {
  nodes: [
    { id: '1', label: 'Root' },
    { id: '2', label: 'A' },
    { id: '3', label: 'B' },
    { id: '4', label: 'C' },
    { id: '5', label: 'D' },
  ],
  edges: [
    { source: '1', target: '2' },
    { source: '1', target: '3' },
    { source: '2', target: '4' },
    { source: '2', target: '5' },
  ],
};

const thirtyNodeTree = (() => {
  const nodes = [{ id: '1', label: 'Root' }];
  const edges = [];
  for (let i = 2; i <= 30; i++) {
    nodes.push({ id: String(i), label: `Node ${i}` });
    const parentId = String(Math.floor(i / 2));
    edges.push({ source: parentId, target: String(i) });
  }
  return { nodes, edges };
})();

describe('mindmapToMarkmapHtml', () => {
  it('returns a string containing the deck title', () => {
    const html = mindmapToMarkmapHtml(fiveNodeTree, 'My Deck');
    expect(typeof html).toBe('string');
    expect(html).toContain('My Deck');
  });

  it('contains a self-contained SVG element', () => {
    const html = mindmapToMarkmapHtml(fiveNodeTree, 'Test');
    expect(html).toContain('<svg');
    expect(html).toContain('markmap');
  });

  it('embeds the tree data as JSON', () => {
    const html = mindmapToMarkmapHtml(fiveNodeTree, 'Test');
    expect(html).toContain('"Root"');
    expect(html).toContain('"children"');
  });

  it('handles a 30-node tree without throwing', () => {
    const html = mindmapToMarkmapHtml(thirtyNodeTree, 'Large Map');
    expect(html).toContain('Root');
    expect(html.length).toBeGreaterThan(10000);
  });

  it('handles an empty tree gracefully', () => {
    const html = mindmapToMarkmapHtml({ nodes: [], edges: [] }, 'Empty');
    expect(html).toContain('null');
    expect(html).toContain('Empty mind map');
  });

  it('inlines the d3 and markmap scripts (no src= references to those libs)', () => {
    const html = mindmapToMarkmapHtml(fiveNodeTree, 'Test');
    expect(html).not.toContain('src="https://');
    expect(html).not.toContain("src='https://");
  });

  it('escapes HTML in node labels', () => {
    const html = mindmapToMarkmapHtml(
      {
        nodes: [{ id: '1', label: '<b>Bold</b>' }],
        edges: [],
      },
      'Test'
    );
    expect(html).not.toContain('<b>Bold</b>');
    const treeJson = /var data = (.*);\n/.exec(html)?.[1] ?? '';
    expect(JSON.parse(treeJson)).toEqual({
      content: '&lt;b&gt;Bold&lt;/b&gt;',
      children: [],
    });
  });

  it('escapes HTML special characters in the deck title', () => {
    const html = mindmapToMarkmapHtml(
      fiveNodeTree,
      '</title><script>alert(1)</script>'
    );
    expect(html).not.toContain('</title><script>');
    expect(html).toContain(
      '&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;'
    );
  });

  it('escapes double-quotes in the deck title', () => {
    const html = mindmapToMarkmapHtml(
      fiveNodeTree,
      '"><img src=x onerror=alert(1)>'
    );
    expect(html).not.toContain('"><img');
    expect(html).toContain('&quot;&gt;&lt;img');
  });

  it('keeps markup in an image filename inert inside the data script', () => {
    const filename = 'figure<!--<script>.png';
    const tree = {
      nodes: [
        {
          id: '1',
          label: 'Root',
          image: { url: `uploads/${filename}`, width: 10, height: 10 },
        },
      ],
      edges: [],
    };
    const html = mindmapToMarkmapHtml(tree, 'Deck', { [filename]: filename });
    const $ = cheerio.load(html);
    const dataScript = $('script').last().text();

    expect($('script')).toHaveLength(3);
    expect(dataScript).not.toContain('</script>');
    expect(dataScript).toContain('markmap.Markmap.create');
    const treeJson = /var data = (.*);\n/.exec(dataScript)?.[1] ?? '';
    expect(JSON.parse(treeJson)).toEqual({
      content: `<img src="figure&lt;!--&lt;script&gt;.png" alt="Root" style="max-width:100%;height:auto;"><br>Root`,
      children: [],
    });
  });

  it('reads each bundle file at most once across multiple calls (memoized)', () => {
    const readFileSyncSpy = vi.spyOn(fs, 'readFileSync');

    mindmapToMarkmapHtml(fiveNodeTree, 'Call 1');
    mindmapToMarkmapHtml(fiveNodeTree, 'Call 2');
    mindmapToMarkmapHtml(fiveNodeTree, 'Call 3');

    const bundleReadCount = readFileSyncSpy.mock.calls.filter(
      (args) =>
        typeof args[0] === 'string' &&
        (args[0].includes('d3.min.js') || args[0].includes('markmap-view'))
    ).length;

    expect(bundleReadCount).toBeLessThanOrEqual(2);

    readFileSyncSpy.mockRestore();
  });
});

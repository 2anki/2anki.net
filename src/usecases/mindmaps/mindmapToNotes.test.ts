import { MAX_MARKDOWN_LABEL_CHARS } from './mindmapLabelHtml';
import { mindmapToNotes } from './mindmapToNotes';

describe('mindmapToNotes', () => {
  it('returns empty array for empty graph', () => {
    const result = mindmapToNotes({ nodes: [], edges: [] });
    expect(result).toEqual([]);
  });

  it('returns empty array for disconnected nodes (no edges)', () => {
    const result = mindmapToNotes({
      nodes: [
        { id: '1', label: 'Root' },
        { id: '2', label: 'Isolated' },
      ],
      edges: [],
    });
    expect(result).toEqual([]);
  });

  it('creates one card per edge (star graph)', () => {
    const result = mindmapToNotes({
      nodes: [
        { id: 'root', label: 'Anatomy' },
        { id: 'a', label: 'Bone' },
        { id: 'b', label: 'Muscle' },
      ],
      edges: [
        { source: 'root', target: 'a' },
        { source: 'root', target: 'b' },
      ],
    });
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('Anatomy');
    expect(result[0].back).toBe('Bone');
    expect(result[1].name).toBe('Anatomy');
    expect(result[1].back).toBe('Muscle');
  });

  it('creates cards for a tree graph', () => {
    const result = mindmapToNotes({
      nodes: [
        { id: '1', label: 'Root' },
        { id: '2', label: 'Child' },
        { id: '3', label: 'Grandchild' },
      ],
      edges: [
        { source: '1', target: '2' },
        { source: '2', target: '3' },
      ],
    });
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('Root');
    expect(result[0].back).toBe('Child');
    expect(result[1].name).toBe('Child');
    expect(result[1].back).toBe('Grandchild');
  });

  it('ignores edges whose source node is missing', () => {
    const result = mindmapToNotes({
      nodes: [{ id: 'b', label: 'B' }],
      edges: [{ source: 'missing', target: 'b' }],
    });
    expect(result).toEqual([]);
  });

  it('ignores edges whose target node is missing', () => {
    const result = mindmapToNotes({
      nodes: [{ id: 'a', label: 'A' }],
      edges: [{ source: 'a', target: 'missing' }],
    });
    expect(result).toEqual([]);
  });

  it('produces valid basic notes', () => {
    const result = mindmapToNotes({
      nodes: [
        { id: '1', label: 'Q' },
        { id: '2', label: 'A' },
      ],
      edges: [{ source: '1', target: '2' }],
    });
    expect(result[0].isValidBasicNote()).toBe(true);
  });

  it('node with image produces a card whose back contains an img tag with the filename', () => {
    const result = mindmapToNotes(
      {
        nodes: [
          { id: '1', label: 'Parent' },
          {
            id: '2',
            label: 'Child with image',
            image: {
              url: '/api/mindmaps/images/42/map-1/abc.png',
              width: 100,
              height: 80,
            },
          },
        ],
        edges: [{ source: '1', target: '2' }],
      },
      { 'abc.png': 'abc.png' }
    );

    expect(result[0].back).toContain('<img src="abc.png"');
    expect(result[0].back).toContain('Child with image');
    expect(result[0].media).toEqual(['abc.png']);
  });

  it('renders markdown in node labels as HTML on both card faces', () => {
    const result = mindmapToNotes({
      nodes: [
        { id: '1', label: '**Mitosis**' },
        { id: '2', label: 'Splits into *two* [cells](https://x.test)' },
      ],
      edges: [{ source: '1', target: '2' }],
    });
    expect(result[0].name).toContain('<strong>Mitosis</strong>');
    expect(result[0].name).not.toContain('**Mitosis**');
    expect(result[0].back).toContain('<em>two</em>');
    expect(result[0].back).toContain('<a href="https://x.test">cells</a>');
  });

  it('shows a label past the markdown cap as escaped text', () => {
    const long = '**a** <b>' + 'x'.repeat(MAX_MARKDOWN_LABEL_CHARS);
    const result = mindmapToNotes({
      nodes: [
        { id: '1', label: long },
        { id: '2', label: '*short*' },
      ],
      edges: [{ source: '1', target: '2' }],
    });
    expect(result[0].name).toBe(
      '**a** &lt;b&gt;' + 'x'.repeat(MAX_MARKDOWN_LABEL_CHARS)
    );
    expect(result[0].back).toBe('<em>short</em>');
  });

  it('renders markdown in a label right at the cap', () => {
    const atCap = '**a**' + 'x'.repeat(MAX_MARKDOWN_LABEL_CHARS - 5);
    const result = mindmapToNotes({
      nodes: [
        { id: '1', label: atCap },
        { id: '2', label: 'b' },
      ],
      edges: [{ source: '1', target: '2' }],
    });
    expect(result[0].name).toBe(
      '<strong>a</strong>' + 'x'.repeat(MAX_MARKDOWN_LABEL_CHARS - 5)
    );
  });

  it('node with image and no filename map falls back to label only', () => {
    const result = mindmapToNotes({
      nodes: [
        { id: '1', label: 'Parent' },
        {
          id: '2',
          label: 'No map',
          image: {
            url: '/api/mindmaps/images/42/map-1/xyz.png',
            width: 100,
            height: 80,
          },
        },
      ],
      edges: [{ source: '1', target: '2' }],
    });
    expect(result[0].back).toBe('No map');
  });

  it('escapes the label and filename inside the img attributes', () => {
    const result = mindmapToNotes(
      {
        nodes: [
          { id: '1', label: 'Parent' },
          {
            id: '2',
            label: `x" onerror="alert(1) <b> & 'q'`,
            image: {
              url: '/api/mindmaps/images/42/map-1/a"b.png',
              width: 100,
              height: 80,
            },
          },
        ],
        edges: [{ source: '1', target: '2' }],
      },
      { 'a"b.png': 'a"b.png' }
    );

    expect(result[0].back).toContain(
      '<img src="a&quot;b.png" alt="x&quot; onerror=&quot;alert(1) &lt;b&gt; &amp; &#39;q&#39;" style="max-width:100%;height:auto;">'
    );
    expect(result[0].back).not.toContain('" onerror="');
  });
});

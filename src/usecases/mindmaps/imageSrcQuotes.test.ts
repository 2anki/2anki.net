import { MindmapData } from './MindmapData';
import { mindmapToMarkmapTree } from './mindmapToMarkmapTree';
import { mindmapToNotes } from './mindmapToNotes';
import { mindmapToClozeNotes } from './mindmapToClozeNotes';

const quotedFilename = `a"b'c.png`;
const escapedSrc = 'src="a&quot;b&#39;c.png"';

const data: MindmapData = {
  nodes: [
    {
      id: '1',
      label: 'Heart',
      image: {
        url: `/api/mindmaps/images/42/map-1/${quotedFilename}`,
        width: 10,
        height: 10,
      },
    },
    { id: '2', label: 'Aorta' },
  ],
  edges: [{ source: '1', target: '2' }],
};
const filenameMap = { [quotedFilename]: quotedFilename };

function cardHtml(notes: { name: string; back: string }[]) {
  return notes.map((note) => note.name + note.back).join('\n');
}

describe('image src with double and single quotes in the filename', () => {
  it('escapes both quotes in the markmap tree', () => {
    const content = mindmapToMarkmapTree(data, filenameMap)?.content ?? '';
    expect(content).toContain(escapedSrc);
    expect(content).not.toContain(quotedFilename);
  });

  it('escapes both quotes on basic cards', () => {
    const html = cardHtml(mindmapToNotes(data, filenameMap));
    expect(html).toContain(escapedSrc);
    expect(html).not.toContain(quotedFilename);
  });

  it('escapes both quotes on cloze cards', () => {
    const html = cardHtml(mindmapToClozeNotes(data, filenameMap));
    expect(html).toContain(escapedSrc);
    expect(html).not.toContain(quotedFilename);
  });
});

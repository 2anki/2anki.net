import { parseBrainstormsJson } from './parseBrainstormsJson';
import { parseOpml } from './parseOpml';
import {
  MINDMAP_FILE_UNREADABLE,
  MindmapFileUnreadableError,
} from './MindmapFileUnreadableError';

describe('MindmapFileUnreadableError', () => {
  it('carries a name that survives the upload worker boundary', () => {
    expect(new MindmapFileUnreadableError('unreadable').name).toBe(
      MINDMAP_FILE_UNREADABLE
    );
  });

  it.each([
    ['an unreadable Brainstorms file', () => parseBrainstormsJson('[]')],
    ['an OPML file with no outline', () => parseOpml('<opml></opml>')],
  ])('is what the parser throws for %s', (_label, parse) => {
    expect(parse).toThrow(MindmapFileUnreadableError);
  });
});

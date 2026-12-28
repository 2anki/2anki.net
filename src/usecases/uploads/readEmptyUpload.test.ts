import { onTestFinished, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

import { CENSUS_MAX_DOCX_TEXT_BYTES } from '../../infrastracture/adapters/fileConversion/documentStructureCensus';
import {
  wordDocumentInflatingPastItsDeclaredSize,
  wordDocumentWithText,
} from '../../test/fakes/chatWordDocuments';
import { conversionChildInProcess } from '../../test/fakes/conversionChildInProcess';
import {
  pageNestedTooDeeply,
  pageOverHalfTheTagWork,
  pageOverTagWork,
  pageUnderTagWork,
} from '../../test/fakes/nestedHtml';

import {
  readEmptyUpload,
  READING_MAX_BYTES,
  READING_MAX_FILES,
} from './readEmptyUpload';

function bytesFrom(contents: Record<string, string | Buffer>) {
  return async (file: { originalname: string }) => {
    const value = contents[file.originalname];
    if (value == null) return null;
    return typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  };
}

describe('readEmptyUpload', () => {
  it('sums the visible structure of text documents', async () => {
    const reading = await readEmptyUpload(
      [
        { originalname: 'notes.html', size: 10 },
        { originalname: 'more.md', size: 10 },
      ],
      bytesFrom({
        'notes.html':
          '<h1>Cell biology</h1><p>The nucleus holds DNA.</p><ul><li>one</li><li>two</li></ul><table><tr><td>x</td></tr></table><img src="a.png">',
        'more.md': 'Just three words',
      }),
      'user:1'
    );
    expect(reading).toEqual({
      kind: 'document',
      words: 12,
      headings: 1,
      listItems: 2,
      tables: 1,
      toggles: 0,
      images: 1,
    });
  });

  it('reads a zip as its entry census', async () => {
    const zip = Buffer.from(
      zipSync({
        'Page abc.html': strToU8('<html></html>'),
        'a.png': strToU8('png'),
        'b.jpg': strToU8('jpg'),
        'deck.colpkg': strToU8('x'),
      })
    );
    const reading = await readEmptyUpload(
      [{ originalname: 'export.zip', size: zip.length }],
      bytesFrom({ 'export.zip': zip }),
      'user:1'
    );
    expect(reading).toEqual({
      kind: 'zip',
      files: 4,
      readable: 1,
      archives: 0,
      imageFiles: 2,
      otherFiles: 1,
    });
  });

  it('counts a wrapper zip whose only entry is another zip', async () => {
    const inner = zipSync({ 'Page abc.html': strToU8('<html></html>') });
    const zip = Buffer.from(zipSync({ 'Export-Part-1.zip': inner }));
    const reading = await readEmptyUpload(
      [{ originalname: 'export.zip', size: zip.length }],
      bytesFrom({ 'export.zip': zip }),
      'user:1'
    );
    expect(reading).toEqual({
      kind: 'zip',
      files: 1,
      readable: 0,
      archives: 1,
      imageFiles: 0,
      otherFiles: 0,
    });
  });

  it('reads the other files of an upload whose Word document is over the census caps, without the child', async () => {
    const { childTasks } = conversionChildInProcess();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const docx = wordDocumentInflatingPastItsDeclaredSize(
      1024,
      CENSUS_MAX_DOCX_TEXT_BYTES + 1
    );

    const reading = await readEmptyUpload(
      [
        { originalname: 'notes.docx', size: docx.length },
        { originalname: 'notes.html', size: 10 },
      ],
      bytesFrom({ 'notes.docx': docx, 'notes.html': '<h1>Cell biology</h1>' }),
      'user:1'
    );

    expect(reading).toMatchObject({ kind: 'document', words: 2, headings: 1 });
    expect(childTasks).not.toHaveBeenCalled();
  });

  it('spends one census allowance across the Word documents of the upload', async () => {
    const { childTasks } = conversionChildInProcess(() =>
      Promise.resolve('<p>notes</p>')
    );
    vi.spyOn(console, 'info').mockImplementation(() => {});
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const docx = wordDocumentWithText('a'.repeat(3 * 1024 * 1024));

    const reading = await readEmptyUpload(
      [
        { originalname: 'a.docx', size: docx.length },
        { originalname: 'b.docx', size: docx.length },
      ],
      bytesFrom({ 'a.docx': docx, 'b.docx': docx }),
      'user:1'
    );

    expect(reading).toMatchObject({ kind: 'document', words: 1 });
    expect(childTasks).toHaveBeenCalledTimes(1);
  });

  it('returns null for formats the census cannot read', async () => {
    const reading = await readEmptyUpload(
      [{ originalname: 'slides.exe', size: 10 }],
      bytesFrom({ 'slides.exe': 'MZ' }),
      'user:1'
    );
    expect(reading).toBeNull();
  });

  it.each(['export.csv', 'export.html', 'export.md', 'export.txt'])(
    'returns null for a zip archive named %s instead of counting its bytes as words',
    async (originalname) => {
      const zip = Buffer.from(
        zipSync({ 'Page abc.html': strToU8('<p>Some words here</p>') })
      );
      const reading = await readEmptyUpload(
        [{ originalname, size: zip.length }],
        bytesFrom({ [originalname]: zip }),
        'user:1'
      );
      expect(reading).toBeNull();
    }
  );

  it('still reads a text document whose first word starts with PK', async () => {
    const reading = await readEmptyUpload(
      [{ originalname: 'terms.csv', size: 20 }],
      bytesFrom({ 'terms.csv': 'PKA phosphorylates proteins' }),
      'user:1'
    );
    expect(reading).toMatchObject({ kind: 'document', words: 3 });
  });

  it('returns null when the bytes are gone', async () => {
    const reading = await readEmptyUpload(
      [{ originalname: 'notes.html', size: 10 }],
      async () => null,
      'user:1'
    );
    expect(reading).toBeNull();
  });

  it('has no reading for a page nested too deeply', async () => {
    const reading = await readEmptyUpload(
      [{ originalname: 'deep.html', size: 10 }],
      bytesFrom({ 'deep.html': pageNestedTooDeeply() }),
      'user:1'
    );
    expect(reading).toBeNull();
  });

  it('has no reading for a page over the tag work limit', async () => {
    const reading = await readEmptyUpload(
      [{ originalname: 'busy.html', size: 10 }],
      bytesFrom({ 'busy.html': pageOverTagWork() }),
      'user:1'
    );
    expect(reading).toBeNull();
  });

  it('reads the files before a page over the tag work limit', async () => {
    const reading = await readEmptyUpload(
      [
        { originalname: 'notes.html', size: 10 },
        { originalname: 'busy.html', size: 10 },
      ],
      bytesFrom({
        'notes.html': '<p>two words</p>',
        'busy.html': pageOverTagWork(),
      }),
      'user:1'
    );
    expect(reading).toMatchObject({ kind: 'document', words: 2 });
  });

  it('reads no file after a page over the tag work limit, which spent the budget', async () => {
    const reading = await readEmptyUpload(
      [
        { originalname: 'busy.html', size: 10 },
        { originalname: 'notes.html', size: 10 },
      ],
      bytesFrom({
        'busy.html': pageOverTagWork(),
        'notes.html': '<p>two words</p>',
      }),
      'user:1'
    );
    expect(reading).toBeNull();
  });

  it('reads the files of a request out of one tag work budget', async () => {
    const reading = await readEmptyUpload(
      [
        { originalname: 'one.html', size: 10 },
        { originalname: 'two.html', size: 10 },
      ],
      bytesFrom({
        'one.html': pageOverHalfTheTagWork('two words'),
        'two.html': pageOverHalfTheTagWork('three more words'),
      }),
      'user:1'
    );
    expect(reading).toMatchObject({ kind: 'document', words: 2 });
  });

  it('reads a deep page under the tag work limit', async () => {
    const reading = await readEmptyUpload(
      [{ originalname: 'deep.html', size: 10 }],
      bytesFrom({ 'deep.html': pageUnderTagWork('two words') }),
      'user:1'
    );
    expect(reading).toMatchObject({ kind: 'document', words: 2 });
  });

  it('still reads the other files beside a page nested too deeply', async () => {
    const reading = await readEmptyUpload(
      [
        { originalname: 'deep.html', size: 10 },
        { originalname: 'notes.html', size: 10 },
      ],
      bytesFrom({
        'deep.html': pageNestedTooDeeply(),
        'notes.html': '<p>two words</p>',
      }),
      'user:1'
    );
    expect(reading).toMatchObject({ kind: 'document', words: 2 });
  });

  it('spends one byte budget across the files it reads', async () => {
    const seen: string[] = [];
    const readBytes = async (file: { originalname: string }) => {
      seen.push(file.originalname);
      return Buffer.from('<p>word</p>');
    };
    const files = [
      { originalname: 'a.html', size: 3 * 1024 * 1024 },
      { originalname: 'b.html', size: 3 * 1024 * 1024 },
      { originalname: 'c.html', size: 1024 },
    ];
    const reading = await readEmptyUpload(files, readBytes, 'user:1');
    expect(seen).toEqual(['a.html', 'c.html']);
    expect(reading).toMatchObject({ kind: 'document', words: 2 });
  });

  it('skips oversized files and stops after the file cap', async () => {
    const readBytes = vi.fn(async () => Buffer.from('<p>word</p>'));
    const files = Array.from({ length: READING_MAX_FILES + 2 }, (_, i) => ({
      originalname: `f${i}.html`,
      size: i === 0 ? READING_MAX_BYTES + 1 : 10,
    }));
    const reading = await readEmptyUpload(files, readBytes, 'user:1');
    expect(readBytes).toHaveBeenCalledTimes(READING_MAX_FILES);
    expect(reading).toMatchObject({ kind: 'document', words: 5 });
  });
});

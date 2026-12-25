import { strToU8, zipSync } from 'fflate';

import {
  EpubNoAnnotationsError,
  EpubTooLargeError,
  MAX_EPUB_BYTES,
  walkEpub,
} from './EpubWalker';
import { MAX_ARCHIVE_ENTRIES } from '../zip/zipLimits';
import {
  storedZipOfSharedRecord,
  zipOfMembers,
} from '../../test/fakes/unusualZips';

interface EpubFixture {
  title?: string;
  author?: string;
  containerXml?: string;
  opfPath?: string;
  xhtml: Record<string, string>;
  extraFiles?: Record<string, string>;
}

function buildEpub(fixture: EpubFixture): Uint8Array {
  const opfPath = fixture.opfPath ?? 'OEBPS/content.opf';
  const containerXml =
    fixture.containerXml ??
    `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${opfPath}" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`;

  const opfXml = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${fixture.title ?? 'Untitled'}</dc:title>
    <dc:creator>${fixture.author ?? 'Unknown'}</dc:creator>
  </metadata>
</package>`;

  const files: Record<string, Uint8Array> = {
    'META-INF/container.xml': strToU8(containerXml),
    [opfPath]: strToU8(opfXml),
  };

  for (const [name, contents] of Object.entries(fixture.xhtml)) {
    files[name] = strToU8(contents);
  }
  for (const [name, contents] of Object.entries(fixture.extraFiles ?? {})) {
    files[name] = strToU8(contents);
  }

  return zipSync(files);
}

const ANNOTATED_XHTML = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
  <p>The book opens with a sentence.</p>
  <p>Later, a key passage: <span epub:type="annotation">cogito ergo sum</span> is highlighted.</p>
  <aside epub:type="annotation">a second highlighted aside</aside>
</body>
</html>`;

const PLAIN_XHTML = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <p>Just a paragraph, no annotations.</p>
</body>
</html>`;

describe('walkEpub', () => {
  it('extracts annotation spans and asides with OPF metadata', () => {
    const epub = buildEpub({
      title: 'Discourse on the Method',
      author: 'René Descartes',
      xhtml: { 'OEBPS/Text/chapter1.xhtml': ANNOTATED_XHTML },
    });

    const result = walkEpub(epub);

    expect(result.source).toBe('epub');
    expect(result.highlights).toHaveLength(2);
    expect(result.highlights[0]).toEqual({
      book: 'Discourse on the Method',
      author: 'René Descartes',
      highlight: 'cogito ergo sum',
    });
    expect(result.highlights[1].highlight).toBe('a second highlighted aside');
  });

  it('throws EpubNoAnnotationsError when no annotation tags are present', () => {
    const epub = buildEpub({
      xhtml: { 'OEBPS/Text/chapter1.xhtml': PLAIN_XHTML },
    });
    expect(() => walkEpub(epub)).toThrow(EpubNoAnnotationsError);
  });

  it('throws EpubTooLargeError when buffer exceeds the cap', () => {
    const epub = buildEpub({
      xhtml: { 'OEBPS/Text/chapter1.xhtml': ANNOTATED_XHTML },
    });
    expect(() => walkEpub(epub, { maxBytes: 100 })).toThrow(EpubTooLargeError);
  });

  it('throws EpubTooLargeError when its chapters decompress past the cap', () => {
    const padded = ANNOTATED_XHTML.replace(
      '<body>',
      () => `<body><p>${'a'.repeat(64 * 1024)}</p>`
    );
    const epub = buildEpub({
      xhtml: { 'OEBPS/Text/chapter1.xhtml': padded },
    });
    expect(epub.byteLength).toBeLessThan(4 * 1024);

    expect(() => walkEpub(epub, { maxDecompressedBytes: 16 * 1024 })).toThrow(
      EpubTooLargeError
    );
  });

  it('charges stored chapters their copied size when they declare an inflated size of 0', () => {
    const chapter = Buffer.from(ANNOTATED_XHTML);
    const epub = storedZipOfSharedRecord(
      chapter,
      Array.from({ length: 8 }, (_, index) => ({
        name: `OEBPS/Text/chapter${index}.xhtml`,
        size: chapter.length,
        originalSize: 0,
      }))
    );

    expect(() =>
      walkEpub(epub, { maxDecompressedBytes: chapter.length * 4 })
    ).toThrow(EpubTooLargeError);
  });

  it('refuses an EPUB with more entries than the archive ceiling', () => {
    const chapter = Buffer.from(ANNOTATED_XHTML);
    const entries = Array.from({ length: MAX_ARCHIVE_ENTRIES }, () => ({
      name: 'OEBPS/Images/cover.jpg',
      size: chapter.length,
      originalSize: chapter.length,
    }));
    entries.push({
      name: 'OEBPS/Text/chapter1.xhtml',
      size: chapter.length,
      originalSize: chapter.length,
    });
    const epub = storedZipOfSharedRecord(chapter, entries);

    expect(() => walkEpub(epub, { maxBytes: epub.length })).toThrow(
      EpubTooLargeError
    );
  });

  it('does not count images toward the decompressed cap', () => {
    const epub = buildEpub({
      xhtml: { 'OEBPS/Text/chapter1.xhtml': ANNOTATED_XHTML },
      extraFiles: { 'OEBPS/Images/cover.jpg': 'x'.repeat(64 * 1024) },
    });

    const result = walkEpub(epub, { maxDecompressedBytes: 16 * 1024 });

    expect(result.highlights.map((entry) => entry.highlight)).toEqual([
      'cogito ergo sum',
      'a second highlighted aside',
    ]);
  });

  it('walks a text EPUB near the upload cap under the default limits', () => {
    const paragraph = '<p>A long chapter of plain prose for the reader.</p>';
    const chapterBody = paragraph.repeat(
      Math.floor((512 * 1024) / paragraph.length)
    );
    const chapters: Record<string, Uint8Array> = {
      'META-INF/container.xml': strToU8(
        '<container><rootfiles><rootfile full-path="OEBPS/content.opf" /></rootfiles></container>'
      ),
      'OEBPS/content.opf': strToU8(
        '<package><metadata><dc:title>Long Book</dc:title></metadata></package>'
      ),
    };
    for (let index = 0; index < 38; index++) {
      chapters[`OEBPS/Text/chapter${index}.xhtml`] = strToU8(
        `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>${chapterBody}<span epub:type="annotation">note ${index}</span></body></html>`
      );
    }
    const epub = zipSync(chapters, { level: 0 });
    expect(epub.byteLength).toBeGreaterThan(19 * 1024 * 1024);
    expect(epub.byteLength).toBeLessThan(MAX_EPUB_BYTES);

    const result = walkEpub(epub);

    expect(result.highlights).toHaveLength(38);
  });

  it('walks a deflated text EPUB near the upload cap at a prose compression ratio', () => {
    const words =
      'the reader turned each page slowly while river light fell'.split(' ');
    let seed = 7;
    const sentences: string[] = [];
    let length = 0;
    while (length < 2 * 1024 * 1024) {
      const sentence: string[] = [];
      for (let index = 0; index < 12; index++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        sentence.push(words[(seed >>> 16) % words.length]);
      }
      const paragraph = `<p>${sentence.join(' ')}.</p>`;
      sentences.push(paragraph);
      length += paragraph.length;
    }
    const chapter = Buffer.from(
      `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>${sentences.join('')}<span epub:type="annotation">kept note</span></body></html>`
    );
    const members = [
      {
        name: 'META-INF/container.xml',
        data: Buffer.from(
          '<container><rootfiles><rootfile full-path="OEBPS/content.opf" /></rootfiles></container>'
        ),
      },
      {
        name: 'OEBPS/content.opf',
        data: Buffer.from(
          '<package><metadata><dc:title>Long Book</dc:title></metadata></package>'
        ),
      },
    ];
    const chapterOnly = zipOfMembers([{ name: 'c.xhtml', data: chapter }]);
    const chapterCount = Math.floor(
      (MAX_EPUB_BYTES - 64 * 1024) / chapterOnly.length
    );
    for (let index = 0; index < chapterCount; index++) {
      members.push({ name: `OEBPS/Text/chapter${index}.xhtml`, data: chapter });
    }
    const epub = zipOfMembers(members);
    const ratio = (chapter.length * chapterCount) / epub.byteLength;
    expect(epub.byteLength).toBeGreaterThan(19 * 1024 * 1024);
    expect(epub.byteLength).toBeLessThan(MAX_EPUB_BYTES);
    expect(ratio).toBeGreaterThan(7);
    expect(ratio).toBeLessThan(8);

    const result = walkEpub(epub);

    expect(result.highlights).toHaveLength(chapterCount);
  }, 60_000);

  it('strips HTML entities and inner markup from annotation text', () => {
    const xhtml = `<?xml version="1.0"?>
<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
  <span epub:type="annotation">Tom &amp; Jerry &lt;b&gt;ran&lt;/b&gt; fast</span>
</body></html>`;
    const epub = buildEpub({
      xhtml: { 'OEBPS/Text/chapter1.xhtml': xhtml },
    });
    const result = walkEpub(epub);
    expect(result.highlights[0].highlight).toBe('Tom & Jerry <b>ran</b> fast');
  });

  it('walks multiple XHTML files', () => {
    const epub = buildEpub({
      xhtml: {
        'OEBPS/Text/chapter1.xhtml': ANNOTATED_XHTML,
        'OEBPS/Text/chapter2.xhtml': `<html xmlns:epub="http://www.idpf.org/2007/ops">
<body><span epub:type="annotation">chapter two highlight</span></body></html>`,
      },
    });
    const result = walkEpub(epub);
    expect(result.highlights).toHaveLength(3);
    expect(
      result.highlights.some((h) => h.highlight === 'chapter two highlight')
    ).toBe(true);
  });

  it('falls back to *.opf discovery when container.xml is missing', () => {
    const epub = buildEpub({
      title: 'Sans Container',
      author: 'Test',
      containerXml: '',
      xhtml: { 'OEBPS/Text/chapter1.xhtml': ANNOTATED_XHTML },
    });
    const result = walkEpub(epub);
    expect(result.highlights[0].book).toBe('Sans Container');
  });

  it('returns empty book/author when no OPF metadata exists', () => {
    // Build a zip directly with no .opf file.
    const epub = zipSync({
      'OEBPS/Text/chapter1.xhtml': strToU8(ANNOTATED_XHTML),
    });
    const result = walkEpub(epub);
    expect(result.highlights[0].book).toBe('');
    expect(result.highlights[0].author).toBe('');
  });

  it('skips zip entries whose names attempt path traversal', () => {
    const epub = zipSync({
      'META-INF/container.xml': strToU8(
        `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`
      ),
      'OEBPS/content.opf': strToU8(
        `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Trusted Book</dc:title>
    <dc:creator>Test</dc:creator>
  </metadata>
</package>`
      ),
      'OEBPS/Text/safe.xhtml': strToU8(ANNOTATED_XHTML),
      '../../../etc/passwd.xhtml': strToU8(
        '<span epub:type="annotation">evil</span>'
      ),
    });
    const result = walkEpub(epub);
    expect(result.highlights.some((h) => h.highlight === 'evil')).toBe(false);
  });
});

describe('walkEpub on unusual annotation markup', () => {
  it.each([
    [`<SPAN EPUB:TYPE='annotation'>upper</Span>`, ['upper']],
    [
      `<span epub:type="annotation">outer <span>inner</span> tail</span>`,
      ['outer inner'],
    ],
    [
      `<span class="h" epub:type="annotation" id="x">after attrs</span>`,
      ['after attrs'],
    ],
    [
      `<spanx epub:type="annotation">no</spanx><span xepub:type="annotation">no2</span><span data-epub:type="annotation">dash</span>`,
      ['dash'],
    ],
    [
      `<span epub:type="annotation">unclosed <aside epub:type="annotation">aside body</aside>`,
      ['aside body'],
    ],
    [
      `<span epub:type="annotation"><aside epub:type="annotation">mixed</span></aside>`,
      ['mixed'],
    ],
    [
      `<span epub:type="annotation" x="<aside epub:type='annotation'">inner aside</aside>`,
      ['inner aside'],
    ],
    [
      `<aside epub:type="annotationx">no</aside><aside epub:type="annotation"></aside><aside epub:type="annotation">  spaced &amp; </aside>`,
      ['spaced &'],
    ],
  ])('reads the highlights in %s', (xhtml, expected) => {
    const epub = buildEpub({ xhtml: { 'OEBPS/Text/chapter1.xhtml': xhtml } });
    expect(walkEpub(epub).highlights.map((h) => h.highlight)).toEqual(expected);
  });

  it('does not treat a > inside the opening tag attributes as its end', () => {
    const epub = buildEpub({
      xhtml: {
        'OEBPS/Text/chapter1.xhtml': `<span title="a>b" epub:type="annotation">gt in attr</span>`,
      },
    });
    expect(() => walkEpub(epub)).toThrow(EpubNoAnnotationsError);
  });
});

describe('walkEpub on a chapter built to stall a backtracking regex', () => {
  it('reads a chapter of unclosed annotation tags in linear time', () => {
    const chapter = `<html><body><span epub:type="annotation">kept note</span>${'<span epub:type="annotation" '.repeat(1_200)}</body></html>`;
    const epub = buildEpub({ xhtml: { 'OEBPS/Text/chapter1.xhtml': chapter } });

    const started = performance.now();
    const result = walkEpub(epub);
    const elapsedMs = performance.now() - started;

    expect(result.highlights.map((h) => h.highlight)).toEqual(['kept note']);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it('reads a chapter of nested annotation openings with no close in linear time', () => {
    const chapter = `<html><body><span epub:type="annotation">kept note</span>${'<span '.repeat(80_000)}epub:type="annotation"></body></html>`;
    const epub = buildEpub({ xhtml: { 'OEBPS/Text/chapter1.xhtml': chapter } });

    const started = performance.now();
    const result = walkEpub(epub);
    const elapsedMs = performance.now() - started;

    expect(result.highlights.map((h) => h.highlight)).toEqual(['kept note']);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});

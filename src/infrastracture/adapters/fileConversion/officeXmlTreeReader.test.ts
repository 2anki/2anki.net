import { strFromU8, unzipSync } from 'fflate';

import {
  buildOfficeXmlTreeWithoutDom,
  readMammothXmlWithoutDom,
  readOfficeXmlTree,
  readOfficeXmlWithMammothDom,
} from './officeXmlTreeReader';
import {
  buildDocx,
  docxFootnoteReference,
  docxImageRun,
  docxLineBreak,
  docxParagraph,
  docxRun,
  docxStructuredBlock,
  docxTab,
  docxTable,
} from '../../../test/fakes/buildDocx';
import {
  longBulletedNotes,
  longLectureNotes,
} from '../../../test/fakes/longWordDocuments';
import { studyNotes } from '../../../test/fakes/studyNotesDocx';
import { wordLayouts } from '../../../test/fakes/wordQuestionAnswerDocx';

const NAMESPACES = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing':
    'wp',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'http://schemas.openxmlformats.org/package/2006/relationships':
    'relationships',
  'http://schemas.openxmlformats.org/package/2006/content-types':
    'content-types',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:mapped': 'm',
  'urn:mapped-to-nothing': '',
};

async function settle(read: () => Promise<unknown>) {
  try {
    return { resolved: await read() };
  } catch (err) {
    return { rejected: err instanceof Error ? err.message : String(err) };
  }
}

async function readBothWays(xml: unknown) {
  return {
    withoutDom: await settle(() => readOfficeXmlTree(xml, NAMESPACES)),
    withDom: await settle(() => readOfficeXmlWithMammothDom(xml, NAMESPACES)),
  };
}

function xmlParts(docx: Buffer): [string, string][] {
  return Object.entries(unzipSync(new Uint8Array(docx)))
    .filter(([name]) => name.endsWith('.xml') || name.endsWith('.rels'))
    .map(([name, bytes]) => [name, strFromU8(bytes)]);
}

const PIXEL = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const generatedDocuments: [string, Buffer][] = [
  ['study notes', studyNotes()],
  ['lecture notes with figures', longLectureNotes(40)],
  ['bulleted notes with figures', longBulletedNotes(400)],
  ...Object.entries(wordLayouts).map(([name, build]): [string, Buffer] => [
    `layout ${name}`,
    build(),
  ]),
  [
    'footnotes, tables, tabs, breaks and a content control',
    buildDocx({
      body:
        docxParagraph(
          docxRun('See note') + docxFootnoteReference('1') + docxTab()
        ) +
        docxTable([
          ['Term', 'Meaning'],
          ['a &amp; b', 'c < d'],
        ]) +
        docxStructuredBlock(
          docxParagraph(
            docxRun('Inside') + docxLineBreak() + docxRun('a block')
          )
        ) +
        docxParagraph(docxImageRun('7')),
      footnotes: { '1': 'A footnote' },
      images: [{ id: '7', bytes: PIXEL }],
    }),
  ],
];

const documentParts = generatedDocuments.flatMap(([document, docx]) =>
  xmlParts(docx).map(([part, xml]): [string, string, string] => [
    document,
    part,
    xml,
  ])
);

const BUILT_WITHOUT_DOM: [string, string][] = [
  [
    'entities and character references',
    '<a>x &amp; y &#x41;&#66;&lt;&gt;&quot;&apos;</a>',
  ],
  ['entities in attributes', '<a b="&quot;1&amp;2&#x41;"/>'],
  ['CRLF and lone CR line endings', '<a>one\r\ntwo\rthree</a>'],
  ['a CDATA section between text', '<a>x<![CDATA[y & z]]>w</a>'],
  ['an empty CDATA section between text', '<a>x<![CDATA[]]>w</a>'],
  ['a comment between text', '<a>x<!-- note -->y</a>'],
  ['an empty comment between text', '<a>x<!---->y</a>'],
  ['a processing instruction between text', '<a>x<?target data?>y</a>'],
  ['text around child elements', '<a>x<b>y</b>z<c/>w</a>'],
  ['whitespace-only text', '<a> <b>\n\t</b> </a>'],
  ['a default namespace', '<a xmlns="urn:mapped"><b c="1"/></a>'],
  [
    'a namespace mapped to an empty prefix',
    '<a xmlns="urn:mapped-to-nothing"><b/></a>',
  ],
  [
    'an unmapped namespace',
    '<q:a xmlns:q="urn:unmapped" q:b="1" c="2"><q:d/></q:a>',
  ],
  ['the xml namespace', '<a xml:space="preserve"> x </a>'],
  ['an undeclared prefix', '<x:a/>'],
  [
    'two attributes mapping to one name',
    '<a xmlns:p="urn:mapped" xmlns:q="urn:mapped" p:b="1" q:b="2"/>',
  ],
  ['a stray end tag', '<a></b></a>'],
  [
    'a script element in the XHTML namespace',
    '<a xmlns="http://www.w3.org/1999/xhtml"><script>x &amp; y</script></a>',
  ],
  ['a byte order mark before the root', '\uFEFF<a/>'],
];

const LEFT_TO_THE_DOM_READER: [string, string][] = [
  [
    'comments and instructions outside the root',
    '<?xml version="1.0"?>\n<!-- c -->\n<a/>\n<!-- d -->',
  ],
  [
    'a namespace named like an object method',
    '<p:a xmlns:p="constructor" p:b="1"/>',
  ],
  ['a namespace named like a prototype property', '<p:a xmlns:p="__proto__"/>'],
  ['an element name with two colons', '<m:a:b xmlns:m="urn:mapped"/>'],
  ['a repeated attribute', '<a b="1" b="2"/>'],
  ['a document type declaration', '<!DOCTYPE a><a/>'],
  ['two root elements', '<a/><b/>'],
  ['a parsererror root', '<parsererror>boom</parsererror>'],
  ['text after the root', '<a/>junk'],
  ['text after the root before a comment', '<a/>junk<!-- c -->'],
  ['text before the root', 'junk<a/>'],
  ['an unclosed element', '<a><b>text'],
  ['a mismatched end tag', '<a><b></a>'],
  ['an end tag in other case', '<a><b></B></a>'],
  ['an unknown entity', '<a>&nbsp;</a>'],
  ['an unquoted attribute', '<a b=1/>'],
  ['an attribute with no value', '<a b/>'],
  ['only whitespace', '  \n '],
  ['only text', 'just text'],
  ['an empty string', ''],
];

describe('readOfficeXmlTree', () => {
  it.each(documentParts)(
    'reads %s, part %s, to the tree the DOM reader builds',
    async (_document, _part, xml) => {
      const { withoutDom, withDom } = await readBothWays(xml);

      expect(buildOfficeXmlTreeWithoutDom(xml, NAMESPACES)).not.toBeNull();
      expect(withDom).toHaveProperty('resolved');
      expect(withoutDom).toStrictEqual(withDom);
    }
  );

  it.each(BUILT_WITHOUT_DOM)(
    'builds %s without the DOM, to the same tree',
    async (_shape, xml) => {
      const { withoutDom, withDom } = await readBothWays(xml);

      expect(buildOfficeXmlTreeWithoutDom(xml, NAMESPACES)).not.toBeNull();
      expect(withoutDom).toStrictEqual(withDom);
    }
  );

  it.each(LEFT_TO_THE_DOM_READER)(
    'leaves %s to the DOM reader, with the same result',
    async (_shape, xml) => {
      const { withoutDom, withDom } = await readBothWays(xml);

      expect(buildOfficeXmlTreeWithoutDom(xml, NAMESPACES)).toBeNull();
      expect(withoutDom).toStrictEqual(withDom);
    }
  );

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a number', 7],
  ])('reads %s the way the DOM reader does', async (_shape, xml) => {
    const { withoutDom, withDom } = await readBothWays(xml);

    expect(withoutDom).toStrictEqual(withDom);
  });
});

describe('readMammothXmlWithoutDom', () => {
  it('finds the reader inside the installed mammoth', () => {
    expect(readMammothXmlWithoutDom()).toBe(true);
  });
});

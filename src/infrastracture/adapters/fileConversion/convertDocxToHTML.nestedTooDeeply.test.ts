import mammoth from 'mammoth';

import {
  convertDocxToHTML,
  convertDocxToHTMLWithoutImages,
} from './convertDocxToHTML';
import {
  wordDocumentWithEntryNamed,
  wordDocumentWithText,
} from '../../../test/fakes/chatWordDocuments';
import { isHtmlNestedTooDeeplyError } from '../../../lib/parser/htmlTooLargeToParse';
import {
  forceWordLayout,
  pairWordQuestionParagraphs,
} from './pairWordQuestionParagraphs';

const TABLE_OPEN = '<w:tbl><w:tr><w:tc>';
const TABLE_CLOSE = '</w:tc></w:tr></w:tbl>';

function documentWithNestedTables(tables: number): Buffer {
  return wordDocumentWithText(
    `</w:t></w:r></w:p>${TABLE_OPEN.repeat(tables)}<w:p><w:r><w:t>Mitosis</w:t></w:r></w:p>${TABLE_CLOSE.repeat(tables)}<w:p><w:r><w:t>`
  );
}

describe.each([
  ['convertDocxToHTML', convertDocxToHTML],
  ['convertDocxToHTMLWithoutImages', convertDocxToHTMLWithoutImages],
])('%s on tables nested inside each other', (_name, convert) => {
  it('refuses a document nested too deeply under its own name', async () => {
    const failure = await convert(documentWithNestedTables(260)).catch(
      (error: unknown) => error
    );

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
  });

  it('converts a document with a few nested tables', async () => {
    await expect(convert(documentWithNestedTables(5))).resolves.toContain(
      'Mitosis'
    );
  });
});

function paragraph(style: string, text: string): string {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

async function documentWithOwnStyle(
  tables: number,
  paragraphs: string[]
): Promise<Buffer> {
  const cells = Array(tables).fill('table > td').join(' > ');
  const styled = await mammoth.embedStyleMap(
    {
      buffer: wordDocumentWithEntryNamed(
        'word/_rels/document.xml.rels',
        `</w:t></w:r></w:p>${paragraphs.join('')}<w:p><w:r><w:t>`
      ),
    },
    `p.Deep => math > mtext > table > mglyph > xmp > ${cells}:fresh`
  );
  return styled.toBuffer();
}

describe('Word HTML that nests deeper once it is rewritten', () => {
  const HEADING = paragraph('Heading1', 'Biology');
  const DEEP = paragraph('Deep', 'Mitosis');
  const BODY = paragraph('Body', 'Cells divide');

  it('refuses a section that nests too deeply inside its toggle', async () => {
    const contents = await documentWithOwnStyle(600, [HEADING, DEEP]);

    const failure = await convertDocxToHTML(contents).catch(
      (error: unknown) => error
    );

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
  });

  it.each([
    ['pairWordQuestionParagraphs', pairWordQuestionParagraphs],
    [
      'forceWordLayout',
      (html: string) => forceWordLayout(html, 'term-definition'),
    ],
  ])('refuses a rewritten page in %s', async (_name, read) => {
    const contents = await documentWithOwnStyle(600, [DEEP, HEADING, BODY]);
    const html = await convertDocxToHTML(contents, undefined, {
      bulletFanOut: true,
    });

    let failure: unknown;
    try {
      read(html);
    } catch (error) {
      failure = error;
    }

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
  });

  it('converts the same document with a few nested tables', async () => {
    const contents = await documentWithOwnStyle(5, [HEADING, DEEP]);

    await expect(convertDocxToHTML(contents)).resolves.toContain('Mitosis');
  });
});

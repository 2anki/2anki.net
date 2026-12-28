import {
  convertDocxToHTML,
  convertDocxToHTMLWithoutImages,
} from './convertDocxToHTML';
import { wordDocumentWithText } from '../../../test/fakes/chatWordDocuments';
import { isHtmlNestedTooDeeplyError } from '../../../lib/parser/htmlTooLargeToParse';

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

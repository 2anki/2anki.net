import { strToU8, zipSync } from 'fflate';

import {
  DOCX_MIME,
  MAX_REQUEST_PARSE_CHARS,
  ZIP_MIME,
  extractAttachmentText,
} from './extractAttachmentText';

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const PACKAGE_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOCUMENT_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdCover" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/cover.png"/>
</Relationships>`;

const COVER_PICTURE = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="100" cy="100"/><wp:docPr id="1" name="Cover"/>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>
<pic:nvPicPr><pic:cNvPr id="1" name="cover.png"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="rIdCover"/></pic:blipFill><pic:spPr/>
</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

function wordDocumentWithCoverPicture(coverBytes: number): Buffer {
  const document = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>${COVER_PICTURE}<w:p><w:r><w:t>Body after the cover</w:t></w:r></w:p></w:body></w:document>`;
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      '_rels/.rels': strToU8(PACKAGE_RELS),
      'word/_rels/document.xml.rels': strToU8(DOCUMENT_RELS),
      'word/document.xml': strToU8(document),
      'word/media/cover.png': new Uint8Array(coverBytes),
    })
  );
}

describe('extractAttachmentText with a Word document holding a picture', () => {
  const coverBytes = MAX_REQUEST_PARSE_CHARS;

  it('reads the body after a cover picture whose base64 alone would fill the parse budget', async () => {
    expect(Math.ceil(coverBytes / 3) * 4).toBeGreaterThan(
      MAX_REQUEST_PARSE_CHARS
    );

    const result = await extractAttachmentText([
      {
        mimeType: DOCX_MIME,
        data: wordDocumentWithCoverPicture(coverBytes),
        fileName: 'essay.docx',
      },
    ]);

    expect(result).toEqual([
      { fileName: 'essay.docx', text: 'Body after the cover' },
    ]);
  });

  it('still reads a later attachment after a Word document with a large picture', async () => {
    const result = await extractAttachmentText([
      {
        mimeType: DOCX_MIME,
        data: wordDocumentWithCoverPicture(coverBytes),
        fileName: 'essay.docx',
      },
      {
        mimeType: ZIP_MIME,
        data: Buffer.from(
          zipSync({ 'notes.html': strToU8('<p>notes after the essay</p>') })
        ),
        fileName: 'later.zip',
      },
    ]);

    expect(result.map((file) => file.text)).toEqual([
      'Body after the cover',
      'notes after the essay',
    ]);
  });
});

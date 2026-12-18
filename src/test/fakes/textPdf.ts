export interface TextPdfPage {
  lines: string[];
  landscape?: boolean;
  fullPageImage?: boolean;
}

function escapePdfString(text: string): string {
  return text.replace(/[\\()]/g, (character) => `\\${character}`);
}

function contentStream(page: TextPdfPage, height: number): string {
  const image = page.fullPageImage
    ? `q 500 0 0 ${height - 100} 50 50 cm /Im1 Do Q\n`
    : '';
  if (page.lines.length === 0) {
    return image;
  }
  const text = page.lines
    .map((line) => `(${escapePdfString(line)}) Tj T*`)
    .join(' ');
  return `${image}BT /F1 10 Tf 14 TL 40 ${height - 40} Td ${text} ET`;
}

function serialize(objects: string[]): Buffer {
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

export function buildTextPdf(pages: TextPdfPage[]): Buffer {
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\x80\nendstream',
  ];
  const pageIds = pages.map((page) => {
    const [width, height] = page.landscape ? [792, 612] : [612, 792];
    const stream = contentStream(page, height);
    objects.push(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`
    );
    const contentId = objects.length;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    return objects.length;
  });
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  return serialize(objects);
}

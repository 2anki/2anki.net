import * as XLSX from 'xlsx';
import { convertXLSXToHTML } from '../convertXLSXToHTML';

describe('convertXLSXToHTML with a reversed header below a blank first row', () => {
  it('maps the columns by header name', () => {
    const worksheet = XLSX.utils.aoa_to_sheet([
      [],
      ['back', 'front'],
      ['hello', 'hola'],
    ]);
    worksheet['!ref'] = 'A1:B3';
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Sheet1');

    const html = convertXLSXToHTML(
      XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
      'Deck'
    );

    expect(html).toContain('<summary>hola</summary>');
    expect(html).toContain('<p>hello</p>');
    expect(html.match(/<ul class="toggle">/g)).toHaveLength(1);
  });
});

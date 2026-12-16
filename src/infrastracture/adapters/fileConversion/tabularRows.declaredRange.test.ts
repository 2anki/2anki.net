import * as XLSX from 'xlsx';
import { sheetRows } from './tabularRows';

const LAST_CELL = 'XFD1048576';

describe('sheetRows on a sheet declared larger than its cells', () => {
  it('reads only the filled rows of a sheet declared to the last column and row', () => {
    const worksheet = XLSX.utils.aoa_to_sheet([
      ['hola', 'hello'],
      ['adios', 'goodbye'],
    ]);
    worksheet['!ref'] = `A1:${LAST_CELL}`;

    expect(sheetRows(worksheet)).toEqual([
      ['hola', 'hello'],
      ['adios', 'goodbye'],
    ]);
  });

  it('keeps a leading empty column in place', () => {
    const worksheet = XLSX.utils.aoa_to_sheet([[]]);
    XLSX.utils.sheet_add_aoa(worksheet, [['hola', 'hello']], { origin: 'B2' });
    worksheet['!ref'] = `A1:${LAST_CELL}`;

    const rows = sheetRows(worksheet);

    expect(rows).toHaveLength(1);
    expect(rows[0][1]).toBe('hola');
    expect(rows[0][2]).toBe('hello');
  });

  it('reads a sheet holding one cell in the last column and row', () => {
    const worksheet = XLSX.utils.aoa_to_sheet([['hola', 'hello']]);
    worksheet[LAST_CELL] = { t: 's', v: 'x' };
    worksheet['!ref'] = `A1:${LAST_CELL}`;

    const rows = sheetRows(worksheet);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(['hola', 'hello']);
    expect(rows[1][16383]).toBe('x');
  });

  it('ignores a stored cell outside the declared range', () => {
    const worksheet = XLSX.utils.aoa_to_sheet([['hola', 'hello']]);
    worksheet.C5 = { t: 's', v: 'outside' };
    worksheet['!ref'] = 'A1:B1';

    expect(sheetRows(worksheet)).toEqual([['hola', 'hello']]);
  });

  it('reads nothing from a sheet with no cells', () => {
    const worksheet: XLSX.WorkSheet = { '!ref': `A1:${LAST_CELL}` };

    expect(sheetRows(worksheet)).toEqual([]);
  });
});

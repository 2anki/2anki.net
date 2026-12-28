import { markWordTableHeaderRows } from './markWordTableHeaderRows';

function table(...rows: string[]): string {
  return `<table>${rows.join('')}</table>`;
}

function row(...cells: string[]): string {
  return `<tr>${cells.map((cell) => `<td><p>${cell}</p></td>`).join('')}</tr>`;
}

describe('markWordTableHeaderRows', () => {
  it('turns a first row naming the fields into header cells', () => {
    const marked = markWordTableHeaderRows(
      table(row('Term', 'Definition'), row('Osmosis', 'Water moving'))
    );
    expect(marked).toBe(
      '<html><head></head><body><table><tbody><tr><th><p>Term</p></th><th><p>Definition</p></th></tr><tr><td><p>Osmosis</p></td><td><p>Water moving</p></td></tr></tbody></table></body></html>'
    );
  });

  it('leaves a document without a table as it is', () => {
    const html = '<p>Term</p><p>Definition</p>';
    expect(markWordTableHeaderRows(html)).toBe(html);
  });

  it('leaves a first row of real content as it is', () => {
    const html = table(
      row('Osmosis', 'Water moving'),
      row('Term', 'Definition')
    );
    expect(markWordTableHeaderRows(html)).toBe(html);
  });

  it('leaves a table Word already gave a header row as it is', () => {
    const html =
      '<table><thead><tr><th><p>Term</p></th><th><p>Definition</p></th></tr></thead><tbody>' +
      row('Osmosis', 'Water moving') +
      '</tbody></table>';
    expect(markWordTableHeaderRows(html)).toBe(html);
  });

  it('marks the first row of a nested table on its own', () => {
    const nested = table(row('Question', 'Answer'), row('Why?', 'Because'));
    const marked = markWordTableHeaderRows(
      `<table><tr><td>${nested}</td><td><p>Notes</p></td></tr></table>`
    );
    expect(marked).toContain('<th><p>Question</p></th><th><p>Answer</p></th>');
    expect(marked).toContain('<td><table>');
  });
});

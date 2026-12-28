import {
  convertedDeckName,
  withoutConvertedExtension,
} from './convertedDeckName';
import { stripLeadingDeckNumbering } from './stripLeadingDeckNumbering';

function nameFor(
  source: string,
  overrides: Partial<Parameters<typeof convertedDeckName>[0]> = {}
) {
  return convertedDeckName({
    chosenName: `${source}.html`,
    fileName: `${source}.html`,
    uploadedNames: [source],
    siblingNames: [],
    applyNumbering: (name) => name,
    ...overrides,
  });
}

describe('convertedDeckName', () => {
  it.each([
    ['Biology notes.docx', 'Biology notes'],
    ['Biology notes.DOCX', 'Biology notes'],
    ['week1/Biology notes.docx', 'week1/Biology notes'],
    ['Chapter 1.2 Heart.docx', 'Chapter 1.2 Heart'],
    ['v2.0 notes.docx', 'v2.0 notes'],
    ['Chapter 1.2.docx', 'Chapter 1.2'],
    ['notes.pdf.docx', 'notes.pdf'],
    ['生物学.docx', '生物学'],
    ['.docx', '.docx'],
    [' .docx', ' .docx'],
    ['week1/.docx', 'week1/.docx'],
  ])('names %s "%s"', (source, expected) => {
    expect(nameFor(source)).toBe(expected);
  });

  it('keeps a name that came from the document itself', () => {
    expect(nameFor('notes.docx', { chosenName: 'Budget.xlsx' })).toBe(
      'Budget.xlsx'
    );
  });

  it('keeps the name of an HTML file nobody converted', () => {
    expect(nameFor('notes.docx', { uploadedNames: ['notes.docx.html'] })).toBe(
      'notes.docx.html'
    );
  });

  it.each([
    ['notes.pdf', 'notes.docx'],
    ['NOTES.xlsx', 'notes.docx'],
    ['week1/notes.pdf', 'notes.docx'],
    ['other.pdf', 'notes'],
    ['notes.docx', 'notes'],
  ])('next to %s names notes.docx "%s"', (sibling, expected) => {
    expect(nameFor('notes.docx', { siblingNames: [sibling] })).toBe(expected);
  });

  it.each([
    [stripLeadingDeckNumbering, 'notes.docx'],
    [(name: string) => name, '1. notes'],
  ])(
    'compares names as the numbering option leaves them (%#)',
    (applyNumbering, expected) => {
      expect(
        nameFor('1. notes.docx', {
          siblingNames: ['2. notes.pdf'],
          applyNumbering,
        })
      ).toBe(expected);
    }
  );

  it('sees a sibling whose accents are stored decomposed', () => {
    const composed = 'café.docx'.normalize('NFC');
    const decomposed = 'café.pdf'.normalize('NFD');

    expect(nameFor(composed, { siblingNames: [decomposed] })).toBe(composed);
  });
});

describe('withoutConvertedExtension', () => {
  it('leaves a name without a converted file ending alone', () => {
    expect(withoutConvertedExtension('Chapter 1.2 Heart')).toBe(
      'Chapter 1.2 Heart'
    );
  });
});

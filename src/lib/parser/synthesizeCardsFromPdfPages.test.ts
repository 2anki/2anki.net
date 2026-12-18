import {
  countPagesWithText,
  synthesizeCardsFromPdfHeadings,
  synthesizeCardsFromPdfPages,
  type PdfPage,
} from './synthesizeCardsFromPdfHeadings';

const LONG = 'A body line long enough to read as text under its heading here.';

function page(...lines: string[]): PdfPage {
  return { text: lines.join('\n') };
}

describe('synthesizeCardsFromPdfPages', () => {
  it('makes one card per page when no line reads as a heading', () => {
    const cards = synthesizeCardsFromPdfPages(
      [page(`${LONG}.`, `${LONG}.`), page(`${LONG}.`)],
      'Week 3 notes'
    );

    expect(cards).toEqual([
      {
        front: 'Week 3 notes (page 1)',
        back: `${LONG}.\n${LONG}.`,
        tags: ['Week_3_notes'],
        pageIndex: 0,
      },
      {
        front: 'Week 3 notes (page 2)',
        back: `${LONG}.`,
        tags: ['Week_3_notes'],
        pageIndex: 1,
      },
    ]);
  });

  it('carries the open heading onto the pages its text runs over', () => {
    const cards = synthesizeCardsFromPdfPages(
      [page('Osmosis', `${LONG}.`), page(`${LONG}.`), page(`${LONG}.`)],
      'Notes'
    );

    expect(cards.map((card) => [card.front, card.pageIndex])).toEqual([
      ['Osmosis', 0],
      ['Osmosis (page 2)', 1],
      ['Osmosis (page 3)', 2],
    ]);
  });

  it('keeps text before the first heading on a card of its own', () => {
    const cards = synthesizeCardsFromPdfPages(
      [page(`${LONG}.`, 'Osmosis', `${LONG}.`)],
      'Notes'
    );

    expect(cards.map((card) => card.front)).toEqual([
      'Notes (page 1)',
      'Osmosis',
    ]);
  });

  it('keeps every heading on a page as its own card', () => {
    const cards = synthesizeCardsFromPdfPages(
      [page('Osmosis', `${LONG}.`, 'Diffusion', `${LONG}.`), page(`${LONG}.`)],
      'Notes'
    );

    expect(cards.map((card) => card.front)).toEqual([
      'Osmosis',
      'Diffusion',
      'Diffusion (page 2)',
    ]);
  });

  it('gives a heading at the foot of a page the body on the next page', () => {
    const cards = synthesizeCardsFromPdfPages(
      [page(`${LONG}.`, 'Osmosis'), page(`${LONG}.`, `${LONG}.`)],
      'Notes'
    );

    expect(cards).toEqual([
      {
        front: 'Notes (page 1)',
        back: `${LONG}.`,
        tags: ['Notes'],
        pageIndex: 0,
      },
      {
        front: 'Osmosis',
        back: `${LONG}.\n${LONG}.`,
        tags: ['Notes'],
        pageIndex: 0,
      },
    ]);
  });

  it('drops page numbers and skips pages with no text', () => {
    const cards = synthesizeCardsFromPdfPages(
      [page(`${LONG}.`, '1'), page('2'), page(`${LONG}.`, 'Page 3')],
      'Notes'
    );

    expect(cards.map((card) => [card.front, card.back])).toEqual([
      ['Notes (page 1)', `${LONG}.`],
      ['Notes (page 3)', `${LONG}.`],
    ]);
  });

  it('fronts the same headings the heading rule finds', () => {
    const pages = [
      page('Osmosis', `${LONG}.`, 'Diffusion', `${LONG}.`),
      page('Active transport', `${LONG}.`),
    ];

    expect(synthesizeCardsFromPdfPages(pages, 'Notes')).toEqual(
      synthesizeCardsFromPdfHeadings(pages, 'Notes')
    );
  });
});

describe('countPagesWithText', () => {
  it('counts pages that keep a line once page numbers drop', () => {
    expect(
      countPagesWithText([page(`${LONG}.`), page('12'), page(''), page('Hi')])
    ).toBe(2);
  });
});

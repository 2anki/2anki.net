import FallbackParser from './FallbackParser';
import CardOption from '../Settings/CardOption';

function cardsFromTxt(contents: string) {
  const parser = new FallbackParser([
    { name: 'notes.txt', contents: Buffer.from(contents) },
  ]);
  return parser
    .run(new CardOption({}))
    .flatMap((deck) => deck.cards)
    .map((card) => ({ front: card.name, back: card.back }));
}

const prose = [
  'Cells are the basic unit of life and every organism is made of them.',
  'Inside each cell, many small structures do different jobs for it.',
  'Some of them turn food into the energy that the cell needs to live.',
  'Others build proteins or carry material from one place to another.',
];

describe('the separators the text-file landing page lists', () => {
  it.each([
    ["' - '", 'Mitochondria - the powerhouse of the cell'],
    ["' = '", 'Mitochondria = the powerhouse of the cell'],
    ['a Tab', 'Mitochondria\tthe powerhouse of the cell'],
    ['a colon and a space', 'Mitochondria: the powerhouse of the cell'],
    ['a double colon', 'Mitochondria::the powerhouse of the cell'],
    ['a full-width colon', 'Mitochondria：the powerhouse of the cell'],
    ['a spaced en dash', 'Mitochondria – the powerhouse of the cell'],
    ['a spaced em dash', 'Mitochondria — the powerhouse of the cell'],
  ])('makes a card from a line split by %s', (_separator, line) => {
    expect(cardsFromTxt(line)).toEqual([
      { front: 'Mitochondria', back: 'the powerhouse of the cell' },
    ]);
  });

  it.each([
    ["' - '", 'Mitochondria - the powerhouse of the cell'],
    ["' = '", 'Mitochondria = the powerhouse of the cell'],
  ])('makes a card from a %s line even in a file of prose', (_s, line) => {
    expect(cardsFromTxt([...prose, line].join('\n'))).toEqual([
      { front: 'Mitochondria', back: 'the powerhouse of the cell' },
    ]);
  });

  it.each([
    ['a colon and a space', 'Mitochondria: the powerhouse of the cell'],
    ['a double colon', 'Mitochondria::the powerhouse of the cell'],
    ['a full-width colon', 'Mitochondria：the powerhouse of the cell'],
    ['a spaced en dash', 'Mitochondria – the powerhouse of the cell'],
    ['a spaced em dash', 'Mitochondria — the powerhouse of the cell'],
  ])('makes no card from a line split by %s in a file of prose', (_s, line) => {
    expect(cardsFromTxt([...prose, line].join('\n'))).toEqual([]);
  });

  it('drops a double-colon line whose term is over 80 characters', () => {
    const term = 'M'.repeat(81);
    expect(
      cardsFromTxt(
        [
          `${term}::the powerhouse of the cell`,
          'Ribosome::where proteins are made',
          'Nucleus::holds the DNA',
        ].join('\n')
      )
    ).toEqual([
      { front: 'Ribosome', back: 'where proteins are made' },
      { front: 'Nucleus', back: 'holds the DNA' },
    ]);
  });
});

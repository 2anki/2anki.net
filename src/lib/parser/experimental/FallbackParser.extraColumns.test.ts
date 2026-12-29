import FallbackParser from './FallbackParser';
import CardOption from '../Settings/CardOption';

function csvCards(fileName: string, csv: string) {
  const parser = new FallbackParser([
    { name: fileName, contents: Buffer.from(csv) },
  ]);
  const decks = parser.run({} as CardOption);
  return decks[0].cards.map((card) => [card.name, card.back]);
}

describe('FallbackParser CSV columns past the front and back', () => {
  it('leaves columns after B off the card when there is no header', () => {
    expect(
      csvCards('vocab.csv', 'Dog,Animal,Mammal,Pet\nCat,Feline,Mammal,Pet')
    ).toEqual([
      ['Dog', 'Animal'],
      ['Cat', 'Feline'],
    ]);
  });

  it('leaves unnamed columns off the card when a header names front and back', () => {
    expect(
      csvCards(
        'brainscape.csv',
        'question,answer,notes\nWhat is 2+2?,4,Basic arithmetic'
      )
    ).toEqual([['What is 2+2?', '4']]);
  });

  it('turns a first row with unrecognised names into a card', () => {
    expect(csvCards('words.csv', 'word,meaning\nDog,Hund')).toEqual([
      ['word', 'meaning'],
      ['Dog', 'Hund'],
    ]);
  });

  it('leaves columns after B off the card in a .tsv file', () => {
    expect(csvCards('words.tsv', 'Hund\tDog\tnoun\nKatze\tCat\tnoun')).toEqual([
      ['Hund', 'Dog'],
      ['Katze', 'Cat'],
    ]);
  });
});

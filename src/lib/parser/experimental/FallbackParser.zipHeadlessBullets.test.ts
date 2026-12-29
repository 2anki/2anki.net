import FallbackParser from './FallbackParser';
import CardOption from '../Settings/CardOption';

describe('FallbackParser on a zip of several headless bullet files', () => {
  it('gives each file its own deck name and keeps the Default card ids', () => {
    const parser = new FallbackParser([
      {
        name: 'Volcano facts.txt',
        contents: Buffer.from('- Magma - molten rock below the surface\n'),
      },
      {
        name: 'Ocean facts.txt',
        contents: Buffer.from('- Tide - the rise and fall of the sea\n'),
      },
    ]);

    const decks = parser.run(new CardOption({}));

    expect(
      decks.map(({ name, guidDeckName }) => ({ name, guidDeckName }))
    ).toEqual([
      { name: 'Volcano facts', guidDeckName: 'Default' },
      { name: 'Ocean facts', guidDeckName: 'Default' },
    ]);
  });
});

import { buildSubdeckDecks } from './buildSubdeckDecks';

describe('buildSubdeckDecks with styled HTML cards (#5812)', () => {
  it('renders styled tags and drops event handlers in each subdeck', () => {
    const [deck] = buildSubdeckDecks([
      {
        deck: 'Lang::Verbs',
        cards: [
          {
            front: "<p style='font-size:22px'><b>Hello</b></p>",
            back: '<span onclick="alert(1)" style="color:red">World</span><script>alert(1)</script>',
          },
        ],
      },
    ]);

    const [note] = deck.cards;
    expect(note.name).toContain('<p style="font-size:22px"><b>Hello</b></p>');
    expect(note.back).toContain('<span style="color:red">World</span>');
    expect(note.back).not.toContain('onclick');
    expect(note.back).toContain('&lt;script&gt;');
  });
});

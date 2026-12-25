import { parseAnkiAppXml } from './parseAnkiAppXml';

const deckWithFront = (front: string) => `<deck name="Rich">
  <cards>
    <card>
      <field name="Front"><rich-text lang="en-US">${front}</rich-text></field>
      <field name="Back"><rich-text lang="en-US">back</rich-text></field>
    </card>
  </cards>
</deck>`;

describe('parseAnkiAppXml — long inline styles', () => {
  it('keeps a 12 KB inline data-image background in the deck', () => {
    const front = `<div style="color:red;background-image:url(data:image/png;base64,${'A'.repeat(12_000)})">b</div>`;

    expect(parseAnkiAppXml(deckWithFront(front)).notes[0].name).toBe(front);
  });

  it('drops a style over 100 KB and keeps the text', () => {
    const front = `<div style="color:red;background-image:url(data:image/png;base64,${'A'.repeat(102_400)})">b</div>`;

    expect(parseAnkiAppXml(deckWithFront(front)).notes[0].name).toBe(
      '<div>b</div>'
    );
  });
});

import { parseAnkiAppXml } from './parseAnkiAppXml';

const deckWithFront = (front: string) => `<deck name="Rich">
  <cards>
    <card>
      <field name="Front"><rich-text lang="en-US">${front}</rich-text></field>
      <field name="Back"><rich-text lang="en-US">back</rich-text></field>
    </card>
  </cards>
</deck>`;

describe('parseAnkiAppXml — data links and scriptable styles', () => {
  it('drops a data link and a scriptable style from a rich-text field', () => {
    const deck = parseAnkiAppXml(
      deckWithFront(
        '<a href="data:text/plain,x">a</a><div style="width: expression(x)">b</div>'
      )
    );

    expect(deck.notes[0].name).toBe('<a>a</a><div>b</div>');
  });

  it('keeps an inline color style and a data image', () => {
    const deck = parseAnkiAppXml(
      deckWithFront(
        '<span style="color:red">c</span><img src="data:image/png;base64,iVBORw0KGgo=" />'
      )
    );

    expect(deck.notes[0].name).toBe(
      '<span style="color:red">c</span><img src="data:image/png;base64,iVBORw0KGgo=" />'
    );
  });

  it('keeps a commented inline style without its comment', () => {
    const deck = parseAnkiAppXml(
      deckWithFront('<span style="color:red /* accent */">c</span>')
    );

    expect(deck.notes[0].name).toBe('<span style="color:red">c</span>');
  });
});

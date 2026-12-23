import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Note from './Note';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

async function cardsFor(html: string, options: Record<string, string> = {}) {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'toggle.html',
    settings: new CardOption({ cherry: 'false', ...options }),
    files: [{ name: 'toggle.html', contents: html }],
    noLimits: true,
    workspace,
  });
  await parser.build(workspace);
  return parser.payload.flatMap((d) => d.cards);
}

const titles = (cards: { name: string }[]) =>
  cards.map((card) => /Q\d/.exec(card.name)?.[0]);

const item = (n: number, body = `<p>Answer ${n}</p>`) =>
  `<li><details><summary>Q${n}</summary>${body}</details></li>`;

const page = (body: string) =>
  `<html><head><title>T</title></head><body><article class="page sans"><header><h1 class="page-title">T</h1></header><div class="page-body">${body}</div></article></body></html>`;

type Toggles = (n: number) => string;

const ID = (n: number) =>
  `3e432d87-07b3-8057-a7da-${String(n).padStart(12, '0')}`;

describe('one list holding several toggles, other shapes', () => {
  it.each([
    ['toggle class, all toggles', 'class="toggle"', { all: 'true' }],
    ['toggle class, page toggles', 'class="toggle"', { all: 'false' }],
    ['no class, all toggles', '', { all: 'true' }],
    ['no class, page toggles', '', { all: 'false' }],
  ])(
    'makes one card per item in a page body with %s',
    async (_, attrs, options) => {
      const cards = await cardsFor(
        page(`<ul ${attrs}>${item(1)}${item(2)}${item(3)}</ul>`),
        options
      );

      expect(titles(cards)).toEqual(['Q1', 'Q2', 'Q3']);
    }
  );

  it.each([
    ['all toggles', { all: 'true' }],
    ['page toggles', { all: 'false' }],
    ['cherry-pick', { cherry: 'true' }],
    ['one toggle per card', { all: 'true', 'max-one-toggle-per-card': 'true' }],
  ])(
    'makes one card per item when each details carries the toggle class, with %s',
    async (_, options) => {
      const bare = (n: number) =>
        `<li><details class="toggle"><summary>🍒 Q${n}</summary><div class="indented"><p>Answer ${n}</p></div></details></li>`;
      const cards = await cardsFor(
        page(`<ul class="toggle">${bare(1)}${bare(2)}${bare(3)}</ul>`),
        options
      );

      expect(titles(cards)).toEqual(['Q1', 'Q2', 'Q3']);
      expect(cards[2].back).toContain('Answer 3');
    }
  );

  it.each([
    ['a numbered list', (n: number) => item(n), 'ol'],
    [
      'items that wrap the toggle in a div',
      (n: number) =>
        item(n).replace('<li>', '<li><div>').replace('</li>', '</div></li>'),
      'ul',
    ],
  ])('makes one card per item in %s', async (_, build, tag) => {
    const cards = await cardsFor(
      page(`<${tag} class="toggle">${build(1)}${build(2)}</${tag}>`),
      { all: 'true' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q2']);
  });

  it.each([
    ['two in one item', (d: Toggles) => `<li>${d(1)}${d(2)}</li>`, 2],
    [
      'the first in a div',
      (d: Toggles) => `<li><div>${d(1)}</div>${d(2)}</li>`,
      2,
    ],
    [
      'a div item before a plain item',
      (d: Toggles) => `<li><div>${d(1)}</div></li><li>${d(2)}</li>`,
      2,
    ],
    [
      'a nested list before a toggle',
      (d: Toggles) =>
        `<li><ul class="toggle"><li>${d(1)}</li></ul>${d(2)}</li>`,
      2,
    ],
    [
      'a div item with a second toggle after it',
      (d: Toggles) => `<li>${d(1)}</li><li><div>${d(2)}</div>${d(3)}</li>`,
      3,
    ],
  ])(
    'lists every class toggle once under cherry-pick: %s',
    async (_, items, count) => {
      const classToggle = (n: number) =>
        `<details class="toggle"><summary>🍒 Q${n}</summary><div class="indented"><p>Answer ${n}</p></div></details>`;
      const cards = await cardsFor(
        page(`<ul class="toggle">${items(classToggle)}</ul>`),
        { cherry: 'true' }
      );

      expect(titles(cards)).toEqual(['Q1', 'Q2', 'Q3'].slice(0, count));
    }
  );

  it('keeps one card for two plain toggles in one item under cherry-pick', async () => {
    const plain = (n: number) =>
      `<details><summary>🍒 Q${n}</summary><p>Answer ${n}</p></details>`;
    const cards = await cardsFor(
      page(
        `<ul class="toggle"><li>${plain(1)}</li><li>${plain(2)}${plain(3)}</li></ul>`
      ),
      { cherry: 'true' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q2']);
  });

  it('keeps the block id when a class toggle sits in a shared list under cherry-pick', async () => {
    const cards = await cardsFor(
      page(
        `<ul class="toggle"><li><details class="toggle" id="${ID(1)}"><summary>🍒 Q1</summary><div class="indented"><p>Answer 1</p></div></details></li></ul>`
      ),
      { cherry: 'true' }
    );

    expect(cards.map((card) => card.notionId)).toEqual([ID(1)]);
  });

  it('keeps every item when the shared ul has an id, and gives the id to the first only', async () => {
    const cards = await cardsFor(
      page(`<ul class="toggle" id="${ID(9)}">${item(1)}${item(2)}</ul>`),
      { all: 'true' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q2']);
    expect(cards.map((card) => card.notionId)).toEqual([ID(9), undefined]);
  });

  it('lists nested items in reading order under cherry-pick', async () => {
    const nested = `<p>Answer 1</p><ul class="toggle">${item(2).replace('Q2', '🍒 Q2')}${item(3)}</ul>`;
    const cards = await cardsFor(
      page(
        `<ul class="toggle">${item(1, nested).replace('Q1', '🍒 Q1')}${item(4).replace('Q4', '🍒 Q4')}</ul>`
      ),
      { cherry: 'true' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q2', 'Q4']);
  });

  it('keeps nested items inside the back of their parent', async () => {
    const nested = `<ul class="toggle">${item(2)}${item(3)}</ul>`;
    const cards = await cardsFor(
      page(`<ul class="toggle">${item(1, nested)}${item(4)}</ul>`),
      { all: 'true', 'max-one-toggle-per-card': 'false' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q4']);
    expect(cards[0].back).toContain('Answer 2');
    expect(cards[0].back).toContain('Answer 3');
  });

  const marker = '<li><p><del>bio</del></p></li>';
  const classItem = (n: number, body = '') =>
    `<li><details class="toggle"><summary>🍒 Q${n}</summary><div class="indented"><p>Answer ${n}</p>${body}</div></details></li>`;
  const sectionTags = { cherry: 'true', 'section-tags': 'true' };

  it.each([
    ['class toggles', marker + classItem(1) + classItem(2)],
    [
      'plain toggles',
      marker + item(1).replace('Q1', '🍒 Q1') + item(2).replace('Q2', '🍒 Q2'),
    ],
    ['a marker between them', classItem(1) + marker + classItem(2)],
  ])(
    'gives a section marker beside the toggles to every card: %s',
    async (_, items) => {
      const cards = await cardsFor(
        page(`<ul class="toggle">${items}</ul>`),
        sectionTags
      );

      expect(titles(cards)).toEqual(['Q1', 'Q2']);
      expect(cards.map((card) => card.tags)).toEqual([['bio'], ['bio']]);
    }
  );

  it('does not spread a section marker inside one toggle to the others', async () => {
    const cards = await cardsFor(
      page(
        `<ul class="toggle">${classItem(1, '<p><del>bio</del></p>')}${classItem(2)}</ul>`
      ),
      sectionTags
    );

    expect(cards.map((card) => card.tags)).toEqual([[], []]);
  });

  it('makes a card for the toggle under each bullet with page toggles', async () => {
    const bullet = (n: number) =>
      `<li>Point ${n}<ul class="toggle">${item(n)}</ul></li>`;
    const cards = await cardsFor(
      page(`<ul class="bulleted-list">${bullet(1)}${bullet(2)}</ul>`),
      { all: 'false' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q2']);
  });

  it('gives a block id to the toggle that carries it, not to the first in the list', async () => {
    const cards = await cardsFor(
      page(
        `<ul class="toggle"><li><div><details><summary>Q1</summary><p>Answer 1</p></details></div></li><li><details id="${ID(2)}"><summary>Q2</summary><p>Answer 2</p></details></li></ul>`
      ),
      { all: 'true' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q2']);
    expect(cards.map((card) => card.notionId)).toEqual([undefined, ID(2)]);
  });

  it('counts every toggle of a numbered list toward the card limit', async () => {
    const workspace = new Workspace(true, 'fs');
    const parser = new DeckParser({
      name: 'toggle.html',
      settings: new CardOption({ cherry: 'false', all: 'true' }),
      files: [
        {
          name: 'toggle.html',
          contents: page(`<ol>${item(1)}${item(2)}${item(3)}</ol>`),
        },
      ],
      noLimits: false,
      cardLimit: 2,
      workspace,
    });
    await parser.build(workspace);

    expect(titles(parser.payload.flatMap((d) => d.cards))).toEqual([
      'Q1',
      'Q2',
    ]);
    expect(parser.cardsHeldBack).toBe(1);
  });

  const classToggleWithId = (n: number) =>
    `<details class="toggle" id="${ID(n)}"><summary>🍒 Q${n}</summary><div class="indented"><p>Answer ${n}</p></div></details>`;

  it.each([
    [
      'a second toggle in the same item',
      `<ul class="toggle"><li>${classToggleWithId(1)}<details id="${ID(2)}"><summary>🍒 Q2</summary><p>Answer 2</p></details></li></ul>`,
    ],
    [
      'the list around it',
      `<ul class="toggle" id="${ID(9)}"><li>${classToggleWithId(1)}</li></ul>`,
    ],
  ])(
    'gives a cherry-picked toggle its own block id, not the id of %s',
    async (_, html) => {
      const cards = await cardsFor(page(html), { cherry: 'true' });

      expect(titles(cards)[0]).toBe('Q1');
      expect(cards[0].notionId).toBe(ID(1));
      expect(titles(cards).filter((title) => title === 'Q1')).toHaveLength(1);
    }
  );

  it('gives a cherry-picked toggle with a toggle in its answer one card each, with their own answers', async () => {
    const inner = classToggleWithId(2);
    const cards = await cardsFor(
      page(
        `<ul class="toggle"><li>${classToggleWithId(1).replace('</p></div>', () => `</p>${inner}</div>`)}</li></ul>`
      ),
      { cherry: 'true' }
    );

    expect(titles(cards)).toEqual(['Q1', 'Q2']);
    expect(cards.map((card) => card.notionId)).toEqual([ID(1), ID(2)]);
    expect(cards[0].back).toContain('Answer 1');
    expect(cards[1].back).toContain('Answer 2');
  });

  it('keeps the numbers of a numbered toggle list inside an answer under cherry-pick', async () => {
    const nested = `<ol start="3">${item(2)}${item(3)}</ol>`;
    const cards = await cardsFor(
      page(
        `<ul class="toggle">${item(1, nested).replace('Q1', '🍒 Q1')}</ul>`
      ).replace('<ol', '<ol class="toggle"'),
      { cherry: 'true', 'max-one-toggle-per-card': 'false' }
    );

    const back = cards[0].back;
    expect(back.match(/<ol[^>]*start="(\d+)"/g)?.join(' ')).toMatch(
      /start="3".*start="4"/
    );
  });

  it('does not spread a section marker that shares an item with a plain toggle', async () => {
    const tagged = (tag: string, n: number) =>
      `<li><p><del>${tag}</del></p><details><summary>🍒 Q${n}</summary><p>Answer ${n}</p></details></li>`;
    const cards = await cardsFor(
      page(`<ul class="toggle">${tagged('bio', 1)}${tagged('chem', 2)}</ul>`),
      sectionTags
    );

    expect(cards.map((card) => card.tags)).toEqual([[], []]);
  });

  it('gives a stored guid to the toggle that carries the block id', async () => {
    const workspace = new Workspace(true, 'fs');
    const parser = new DeckParser({
      name: 'toggle.html',
      settings: new CardOption({ cherry: 'false', all: 'true' }),
      files: [
        {
          name: 'toggle.html',
          contents: page(
            `<ul class="toggle"><li><div><details><summary>Q1</summary><p>Answer 1</p></details></div></li><li><details id="${ID(2)}"><summary>Q2</summary><p>Answer 2</p></details></li></ul>`
          ),
        },
      ],
      noLimits: true,
      workspace,
      knownGuids: { [ID(2)]: 'stored-guid' },
    });
    await parser.build(workspace);

    const cards = parser.payload.flatMap((deck) => deck.cards);
    expect(titles(cards)).toEqual(['Q1', 'Q2']);
    expect(cards[0].guid).not.toBe('stored-guid');
    expect(cards[1].guid).toBe('stored-guid');
  });

  const M = '<p><del>bio</del></p>';
  const C = (n: number) =>
    `<details class="toggle"><summary>🍒 Q${n}</summary><p>Answer ${n}</p></details>`;
  const P = (n: number) =>
    `<details><summary>🍒 Q${n}</summary><p>Answer ${n}</p></details>`;
  const PM = (n: number) => P(n).replace('</details>', () => `${M}</details>`);
  const listed = (n: number) => `<ul class="toggle"><li>${P(n)}</li></ul>`;

  it.each([
    ['class toggles', [M + C(1), C(2), C(3)], [['bio'], ['bio'], ['bio']]],
    ['nested lists', [M + listed(1), listed(2)], [['bio'], ['bio']]],
    ['plain, then class', [M + P(1), C(2)], [[], ['bio']]],
    ['plain, then a nested list', [M + P(1), listed(2)], [[], ['bio']]],
    ['inside a plain toggle, then class', [PM(1), C(2)], [[], ['bio']]],
    ['inside a plain toggle, then a list', [PM(1), listed(2)], [[], ['bio']]],
    ['inside a plain toggle, then plain', [PM(1), P(2)], [[], []]],
  ])(
    'gives a marker in the first item to the toggles main gave it to: %s',
    async (_, items, tags) => {
      const list = items.map((html) => `<li>${html}</li>`).join('');
      const cards = await cardsFor(
        page(`<ul class="toggle">${list}</ul>`),
        sectionTags
      );

      expect(cards.map((card) => card.tags)).toEqual(tags);
    }
  );

  it('counts on from zero when a numbered list starts there', async () => {
    const nested = `<ol class="toggle" start="0">${item(2)}${item(3)}</ol>`;
    const cards = await cardsFor(
      page(`<ul class="toggle">${item(1, nested).replace('Q1', '🍒 Q1')}</ul>`),
      { cherry: 'true', 'max-one-toggle-per-card': 'false' }
    );

    expect(cards[0].back).toMatch(/start="0"[\s\S]*start="1"/);
  });

  it('reads many markers in one item in linear time', async () => {
    const markers = '<del>a</del>'.repeat(16_000);
    const started = performance.now();
    await cardsFor(
      page(
        `<ul class="toggle"><li>${markers}${P(1)}</li><li>${P(2)}</li></ul>`
      ),
      sectionTags
    );

    expect(performance.now() - started).toBeLessThan(8_000);
  });

  it('gives the first of two plain toggles in one item the id of the second, as before', async () => {
    const cards = await cardsFor(
      page(
        `<ul class="toggle"><li><div>${P(1)}</div><details id="${ID(2)}"><summary>🍒 Q2</summary><p>Answer 2</p></details></li></ul>`
      ),
      { all: 'true' }
    );

    expect(cards[0].name).toContain('Q1');
    expect(cards[0].notionId).toBe(ID(2));
  });

  it('gives a class toggle the id of a plain one in the same item without cherry-pick, as before', async () => {
    const cards = await cardsFor(
      page(
        `<ul class="toggle"><li>${classToggleWithId(1)}<details id="${ID(2)}"><summary>Q2</summary><p>Answer 2</p></details></li></ul>`
      ),
      { all: 'true' }
    );

    expect(cards[0].name).toContain('Q1');
    expect(cards[0].notionId).toBe(ID(2));
  });

  it('merges many section tags into a card in linear time', () => {
    const parser = new DeckParser({
      name: 'toggle.html',
      settings: new CardOption(sectionTags),
      files: [{ name: 'toggle.html', contents: page('') }],
      noLimits: true,
      workspace: new Workspace(true, 'fs'),
    });
    const card = new Note('Q', 'A');
    card.sectionTags = Array.from({ length: 60_000 }, (_, n) => `m${n}`);
    const started = performance.now();
    parser.locateTags(card, []);

    expect(performance.now() - started).toBeLessThan(500);
    expect(card.tags).toEqual(card.sectionTags);
  });
});

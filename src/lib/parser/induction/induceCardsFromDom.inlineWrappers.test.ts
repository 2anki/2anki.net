import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element, Text } from 'domhandler';

import { DeckParser } from '../DeckParser';
import CardOption from '../Settings';
import Workspace from '../WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { induceCardsFromDom, sliceElementHtml } from './induceCardsFromDom';

beforeEach(() => setupTests());

const EMPTY_STRIPPABLE_INLINE =
  'strong,em,b,i,span,mark,code,u,del,ins,small,sub,sup,a';
const VOID_CONTENT = 'img,br,hr,embed,audio,video,iframe,svg,picture';

function sliceAsMainDid(
  dom: CheerioAPI,
  element: Element,
  from: number,
  to: number
): string {
  const clone = dom(element).clone();
  let offset = 0;
  const walk = (node: AnyNode) => {
    if (node.type === 'text') {
      const textNode = node as Text;
      const data = textNode.data ?? '';
      const start = offset;
      offset += data.length;
      const overlapFrom = Math.max(from, start);
      const overlapTo = Math.min(to, offset);
      textNode.data =
        overlapFrom < overlapTo
          ? data.slice(overlapFrom - start, overlapTo - start)
          : '';
      return;
    }
    for (const child of (node as Element).children ?? []) walk(child);
  };
  for (const child of clone.get(0)?.children ?? []) walk(child);
  clone.find(EMPTY_STRIPPABLE_INLINE).each((_index, wrapper) => {
    const node = dom(wrapper);
    if (node.text().trim() === '' && node.find(VOID_CONTENT).length === 0) {
      node.remove();
    }
  });
  return (clone.html() ?? '').trim();
}

function spans(dom: CheerioAPI, element: Element): [number, number][] {
  const length = dom(element).text().length;
  return [
    [0, length],
    [0, Math.floor(length / 2)],
    [Math.min(1, length), length],
  ];
}

function expectSlicesAsMain(dom: CheerioAPI, element: Element): void {
  for (const [from, to] of spans(dom, element)) {
    expect(sliceElementHtml(dom, element, from, to)).toBe(
      sliceAsMainDid(dom, element, from, to)
    );
  }
}

const FRAGMENTS = [
  '<strong></strong>',
  'Osmosis<strong></strong>',
  '<strong> </strong>text',
  '<strong>\n\t</strong>',
  '<em><strong></strong></em>',
  '<em> <strong> </strong> </em>',
  '<strong><img src="a.png"></strong>',
  '<strong><br></strong>',
  '<em><strong><br></strong></em>',
  '<span><hr></span>',
  '<a href="https://example.org"></a>',
  '<a href="https://example.org"><img src="b.png"></a>',
  '<mark>hi</mark><mark></mark>',
  '<code></code> code',
  '<u></u><del></del><ins></ins><small></small><sub></sub><sup></sup>',
  '<b></b><i></i>',
  'text <strong>bold</strong> <em></em> tail',
  '<span><span><span></span></span></span>',
  '<span><span>x</span><span></span></span>',
  '<strong><em></em>word</strong>',
  '<div><strong></strong>kept</div>',
  '<strong><svg></svg></strong>',
  '<span><video></video></span>',
  '<span><iframe></iframe></span>',
  '<span><picture></picture></span>',
  '<span><embed></span>',
  '<span><audio></audio></span>',
  '<strong>&nbsp;</strong>',
  '<strong><!-- note --></strong>',
  'a<strong></strong>b<em></em>c<span> </span>d',
  '<b>1</b><i></i>'.repeat(5),
  '<strong><span></span><img src="c.png"><span></span></strong>',
  '<a><b></b></a><a><b>x</b></a>',
  '<p><em></em></p><p>after<strong> </strong></p>',
  '<span>  <br>  </span><span> </span>',
  '<span><em><img src="d.png"></em></span>',
  '<span><svg><a></a></svg></span>',
  '<span><svg><a><text>x</text></a></svg></span>',
  '<span><script>var x;</script></span>',
  '<span><style> </style></span>',
  '<em>one</em><em></em><em>two</em><em> </em>',
  '<b><template><img src="t.png"></template></b>',
  '<b><template>text inside</template></b>',
  '<template><b></b></template><i></i>',
  '<x-term><template><span></span></template></x-term><span></span>',
  '<math><mi></mi><a></a></math>',
  '<b><noscript><img src="n.png"></noscript></b>',
  '<b><script></script></b><i><script>var i;</script></i>',
  '<b><style></style></b><i><style>i{}</style></i>',
  '<b><template></template></b>',
  '<b><template> </template></b><i><template><br></template> </i>',
  '<template><strong><template><br></template></strong><a></a></template>',
  '<template><em> </em><em><template><svg></svg></template></em></template>',
  '<strong></strong><template><b>kept</b></template><em></em>',
  '<template><template><span></span></template><i>x</i></template>',
  '<span><b><template><img src="t.png"></template></b><template></template></span>',
  '<template><b><i></i></b><b><img src="t.png"></b></template>',
  '<i><template><template><img src="t.png"></template></template></i>',
  '<svg><template><a></a>x<a> </a></template></svg>',
  '<math><template><a></a><mi>x</mi></template></math>',
  '<b><svg><template><a></a></template></svg></b><i></i>',
  '',
  'plain text only',
];

const PAGE =
  '<html><head><template><b></b></template><style></style></head><body><p>a<b></b><template><i></i></template><em> </em></p></body></html>';

describe('sliceElementHtml cleaning emptied wrappers', () => {
  it('covers at least 30 fragments', () => {
    expect(FRAGMENTS.length).toBeGreaterThanOrEqual(30);
  });

  it.each(FRAGMENTS)(
    'slices %j exactly as main did, one removal at a time',
    (fragment) => {
      const dom = cheerio.load(`<div id="root">${fragment}</div>`);
      expectSlicesAsMain(dom, dom('#root').get(0) as Element);
    }
  );

  it.each(FRAGMENTS)(
    'slices a template holding %j exactly as main did',
    (fragment) => {
      const dom = cheerio.load(
        `<div><template id="root">${fragment}<sup></sup></template></div>`
      );
      expectSlicesAsMain(dom, dom('#root').get(0) as Element);
    }
  );

  it.each(['svg', 'math'])(
    'slices a template inside %s, which has no content fragment, as main did',
    (foreign) => {
      const dom = cheerio.load(
        `<div><${foreign}><template id="root">Q: x<a></a><a> </a>y</template></${foreign}></div>`
      );
      expectSlicesAsMain(dom, dom('#root').get(0) as Element);
    }
  );

  it('cleans the wrappers of a guessed card held in svg templates as main did', () => {
    const dom = cheerio.load(
      '<html><body><svg class="page-body"><template>Q: Which bone?<a></a></template><template>A: Femur<a></a></template></svg></body></html>'
    );
    const [card] = induceCardsFromDom(dom, 'guess');
    expect([card.name, card.back]).toEqual(['Which bone?', 'Femur']);
  });

  it.each(['html', 'body', 'p', 'template'])(
    'slices a whole page from its %s element exactly as main did',
    (context) => {
      const dom = cheerio.load(PAGE);
      expectSlicesAsMain(dom, dom(context).get(0) as Element);
    }
  );

  it('leaves no empty wrapper on an uploaded page whose markers are bold', () => {
    const pairs = [
      ['What is osmosis?', 'Water crossing a membrane'],
      ['What is diffusion?', 'Particles spreading out'],
      ['What is mitosis?', 'Division into two cells'],
    ]
      .map(
        ([question, answer]) =>
          `<p><strong>Q:</strong> ${question}</p><p><strong>A:</strong> <em>${answer}</em></p>`
      )
      .join('');
    const parser = new DeckParser({
      name: 'notes.html',
      settings: new CardOption({ cherry: 'false' }),
      files: [
        {
          name: 'notes.html',
          contents: `<html><body><div class="page-body">${pairs}</div></body></html>`,
        },
      ],
      noLimits: true,
      workspace: new Workspace(true, 'fs'),
    });
    const cards = parser.payload[0].cards.map((card) => [card.name, card.back]);
    expect(cards[0]).toEqual([
      'What is osmosis?',
      '<em>Water crossing a membrane</em>',
    ]);
    expect(cards).toHaveLength(3);
  });

  it('cuts a front out of a paragraph with a template, as main did', () => {
    const dom = cheerio.load('<p>x<b><template><img></template></b>y</p>');
    expect(sliceElementHtml(dom, dom('p').get(0) as Element, 0, 1)).toBe('x');
  });
});

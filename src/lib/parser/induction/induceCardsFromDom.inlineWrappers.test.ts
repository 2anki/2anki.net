import * as cheerio from 'cheerio';
import type { Cheerio, CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

import { DeckParser } from '../DeckParser';
import CardOption from '../Settings';
import Workspace from '../WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import {
  removeEmptyInlineWrappers,
  sliceElementHtml,
} from './induceCardsFromDom';

beforeEach(() => setupTests());

const EMPTY_STRIPPABLE_INLINE =
  'strong,em,b,i,span,mark,code,u,del,ins,small,sub,sup,a';
const VOID_CONTENT = 'img,br,hr,embed,audio,video,iframe,svg,picture';

function removeOneAtATime(dom: CheerioAPI, clone: Cheerio<Element>): void {
  clone.find(EMPTY_STRIPPABLE_INLINE).each((_index, element) => {
    const node = dom(element);
    if (node.text().trim() === '' && node.find(VOID_CONTENT).length === 0) {
      node.remove();
    }
  });
}

function linkedShape(node: AnyNode): string {
  if (node.type === 'text') return node.data;
  if (!('children' in node)) return `#${node.type}`;
  let inner = '';
  let child = node.firstChild;
  while (child != null) {
    expect(child.parent).toBe(node);
    inner += linkedShape(child);
    child = child.next;
  }
  const name = 'name' in node ? node.name : node.type;
  return `<${name}>${inner}</${name}>`;
}

function cleaned(
  fragment: string,
  clean: (dom: CheerioAPI, clone: Cheerio<Element>) => void
): { html: string; links: string } {
  const dom = cheerio.load(`<div id="root">${fragment}</div>`);
  const clone = dom('#root').clone() as Cheerio<Element>;
  clean(dom, clone);
  return { html: clone.html() ?? '', links: linkedShape(clone.get(0)!) };
}

const removeAllAtOnce = (_dom: CheerioAPI, clone: Cheerio<Element>) =>
  removeEmptyInlineWrappers(clone);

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
  '',
  'plain text only',
];

const PAGE =
  '<html><head><template><b></b></template><style></style></head><body><p>a<b></b><template><i></i></template><em> </em></p></body></html>';

describe('removeEmptyInlineWrappers', () => {
  it('covers at least 30 fragments', () => {
    expect(FRAGMENTS.length).toBeGreaterThanOrEqual(30);
  });

  it.each(FRAGMENTS)(
    'cleans %j exactly as one removal at a time did',
    (fragment) => {
      expect(cleaned(fragment, removeAllAtOnce)).toEqual(
        cleaned(fragment, removeOneAtATime)
      );
    }
  );

  it.each(['html', 'body', 'p'])(
    'cleans a whole page from its %s element as one removal at a time did',
    (context) => {
      const clean = (
        apply: (dom: CheerioAPI, clone: Cheerio<Element>) => void
      ) => {
        const dom = cheerio.load(PAGE);
        const clone = dom(context).clone() as Cheerio<Element>;
        apply(dom, clone);
        return { html: clone.html() ?? '', links: linkedShape(clone.get(0)!) };
      };
      expect(clean(removeAllAtOnce)).toEqual(clean(removeOneAtATime));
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

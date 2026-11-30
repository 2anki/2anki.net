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
  '',
  'plain text only',
];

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

  it('cuts a paragraph of 40 000 formatting run pairs in linear time', () => {
    const runs = Array.from(
      { length: 40_000 },
      (_unused, index) => `<strong>b${index}</strong><em>i${index}</em>`
    ).join('');
    const dom = cheerio.load(`<p>Term - ${runs}</p>`);
    const paragraph = dom('p').get(0) as Element;
    expect(sliceElementHtml(dom, paragraph, 0, 4)).toBe('Term');
  }, 5_000);
});

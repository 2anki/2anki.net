import { createHash } from 'node:crypto';
import fs from 'node:fs';

import { DeckParser } from '../DeckParser';
import CardOption from '../Settings/CardOption';
import Workspace from '../WorkSpace';

export interface ListFallbackOutput {
  cardCount: number;
  deckInfoSha256: string;
}

const page = (body: string) =>
  `<!DOCTYPE html><html><head><title>Lists</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;

export function toggleChainPage(depth: number): string {
  let body = '<p>deepest</p>';
  for (let level = depth; level > 0; level--) {
    body = `<ul class="toggle"><li><details open=""><summary>Level ${level}</summary><div class="indented">${body}</div></details></li></ul>`;
  }
  return page(body);
}

export function bulletChainPage(depth: number): string {
  let body = '';
  for (let level = depth; level > 0; level--) {
    body = `<ul class="bulleted-list"><li>Item ${level}${body}</li></ul>`;
  }
  return page(body);
}

export function alternatingListChainPage(depth: number): string {
  let body = '';
  for (let level = depth; level > 0; level--) {
    const tag = level % 2 === 0 ? 'ol' : 'ul';
    body = `<${tag}><li>Item ${level}${body}</li></${tag}>`;
  }
  return page(body);
}

export function menuChainPage(depth: number): string {
  let body = '';
  for (let level = depth; level > 1; level--) {
    body = `<menu><li>Item ${level}${body}</li></menu>`;
  }
  return page(`<ul><li>Item 1${body}</li></ul>`);
}

function looseItemsPage(): string {
  return page(
    [
      '<div><li>Loose one</li><li>Loose two</li></div>',
      '<ul><div><li>Wrapped item</li></div><li>Direct item<blockquote><li>Quoted item</li></blockquote></li></ul>',
      '<ol><li>Numbered<ul><li>Inner bullet</li></ul></li></ol>',
    ].join('')
  );
}

function clozeToggleChainPage(depth: number): string {
  let body = '<p>The {{c1::mitochondria}} make energy</p>';
  for (let level = depth; level > 0; level--) {
    body = `<ul class="toggle"><li><details open=""><summary>Step {{c${level}::${level}}}</summary><div class="indented">${body}</div></details></li></ul>`;
  }
  return page(body);
}

function branchedList(depth: number, path: string): string {
  if (depth === 0) {
    return '';
  }
  const tag = depth % 2 === 0 ? 'ol' : 'ul';
  const items = ['a', 'b']
    .map(
      (branch) =>
        `<li>Point ${path}${branch} with <strong>bold</strong>${branchedList(depth - 1, `${path}${branch}`)}</li>`
    )
    .join('');
  return `<${tag} class="${tag === 'ol' ? 'numbered-list' : 'bulleted-list'}">${items}</${tag}>`;
}

export function branchedListPage(depth: number): string {
  return page(`<h1>Notes</h1>${branchedList(depth, '')}`);
}

function imageToggleChainPage(depth: number): string {
  let body = '<p>deepest <img src="x.png"></p>';
  for (let level = depth; level > 0; level--) {
    body = `<ul class="toggle"><li><details open=""><summary>Level ${level} <img src="x.png"></summary><div class="indented">${body}</div></details></li></ul>`;
  }
  return page(body);
}

function imageBranchedList(depth: number, path: string): string {
  if (depth === 0) {
    return '';
  }
  const tag = depth % 2 === 0 ? 'ol' : 'ul';
  const items = ['a', 'b']
    .map(
      (branch) =>
        `<li>Point ${path}${branch} <img src="x.png">${imageBranchedList(depth - 1, `${path}${branch}`)}</li>`
    )
    .join('');
  return `<${tag}>${items}</${tag}>`;
}

function imageBranchedListPage(depth: number): string {
  return page(`<h1>Notes</h1>${imageBranchedList(depth, '')}`);
}

export const LIST_FALLBACK_CASES: {
  name: string;
  html: () => string;
  settings: Record<string, string>;
}[] = [
  ...[1, 2, 3, 4, 5, 6, 32].flatMap((depth) => [
    {
      name: `toggle chain of depth ${depth}, cherry pick with no cherry`,
      html: () => toggleChainPage(depth),
      settings: { cherry: 'true' },
    },
    {
      name: `bullet chain of depth ${depth}`,
      html: () => bulletChainPage(depth),
      settings: {},
    },
  ]),
  ...[2, 4, 6].map((depth) => ({
    name: `branched bullet and numbered lists of depth ${depth}`,
    html: () => branchedListPage(depth),
    settings: {},
  })),
  ...[6, 32].map((depth) => ({
    name: `alternating bullet and numbered chain of depth ${depth}`,
    html: () => alternatingListChainPage(depth),
    settings: {},
  })),
  ...[4, 32].map((depth) => ({
    name: `toggle chain of depth ${depth} with images, cherry pick with no cherry`,
    html: () => imageToggleChainPage(depth),
    settings: { cherry: 'true' },
  })),
  {
    name: 'branched lists of depth 4 with images',
    html: () => imageBranchedListPage(4),
    settings: {},
  },
  {
    name: 'menu chain of depth 6',
    html: () => menuChainPage(6),
    settings: {},
  },
  {
    name: 'items outside a list or behind a wrapper',
    html: looseItemsPage,
    settings: {},
  },
  {
    name: 'cloze toggle chain of depth 4 with cloze mode off',
    html: () => clozeToggleChainPage(4),
    settings: { cherry: 'true', cloze: 'false' },
  },
  {
    name: 'bullet chain of depth 3 with indented bullets off',
    html: () => bulletChainPage(3),
    settings: { 'disable-indented-bullets': 'true' },
  },
  {
    name: 'branched lists of depth 4 with indented bullets off',
    html: () => branchedListPage(4),
    settings: { 'disable-indented-bullets': 'true' },
  },
];

function comparableDeckInfo(deckInfo: Record<string, unknown>[]): unknown {
  return deckInfo.map(({ id: _randomId, ...rest }) => rest);
}

export async function captureListFallbackOutput(
  html: string,
  settings: Record<string, string>
): Promise<ListFallbackOutput> {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'Lists.html',
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      ...settings,
    }),
    files: [{ name: 'Lists.html', contents: html }],
    noLimits: true,
    workspace,
  });
  const deckInfoPath = await parser.writeDeckInfo(workspace);
  const deckInfo = JSON.parse(fs.readFileSync(deckInfoPath, 'utf8')) as (Record<
    string,
    unknown
  > & { cards: unknown[] })[];
  return {
    cardCount: deckInfo.reduce((total, deck) => total + deck.cards.length, 0),
    deckInfoSha256: createHash('sha256')
      .update(JSON.stringify(comparableDeckInfo(deckInfo)))
      .digest('hex'),
  };
}

import fs from 'fs';
import path from 'path';

import { DeckParser } from '../DeckParser';
import CardOption from '../Settings/CardOption';
import Workspace from '../WorkSpace';

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..');

export const TOGGLES_IN_ONE_LIST_OWNER = 7;

const page = (body: string) =>
  `<!DOCTYPE html><html><head><title>Toggles</title></head><body><article id="0f0e0d0c-0b0a-4909-8807-060504030201" class="page sans"><div class="page-body">${body}</div></article></body></html>`;

const toggleItem = (question: string, answer: string) =>
  `<li><details open=""><summary>${question}</summary><p>${answer}</p></details></li>`;

const threeItems = [
  toggleItem('Question one', 'Answer one'),
  toggleItem('Question two', 'Answer two'),
  toggleItem('Question three', 'Answer three'),
].join('\n');

export const MULTI_TOGGLE_LIST_PAGES: Record<string, string> = {
  'bare ul.toggle': `<ul class="toggle">\n${threeItems}\n</ul>`,
  'ul.toggle in a page body': page(`<ul class="toggle">\n${threeItems}\n</ul>`),
  'ul.toggle with a list id': page(
    `<ul id="11111111-2222-4333-8444-555555555555" class="toggle">${threeItems}</ul>`
  ),
  'ul.toggle with a plain item between toggles': page(
    `<ul class="toggle">${toggleItem('Question one', 'Answer one')}<li>A plain line</li>${toggleItem('Question two', 'Answer two')}${toggleItem('Question three', 'Answer three')}</ul>`
  ),
};

export const UNCHANGED_PAGES: Record<string, () => string> = {
  'one toggle per list': () =>
    page(
      [
        `<ul class="toggle">${toggleItem('Question one', 'Answer one')}</ul>`,
        `<ul class="toggle">${toggleItem('Question two', 'Answer two')}</ul>`,
        `<ul class="toggle">${toggleItem('Question three', 'Answer three')}</ul>`,
      ].join('')
    ),
  'one toggle holding a list of toggles and nested bullets': () =>
    page(
      `<ul class="toggle"><li><details open=""><summary>Outer question</summary><p>Outer answer</p><ul class="toggle">${toggleItem('Inner one', 'Inner answer one')}${toggleItem('Inner two', 'Inner answer two')}</ul><ul class="bulleted-list"><li>Point a<ul class="bulleted-list"><li>Point a1</li><li>Point a2</li></ul></li><li>Point b</li></ul></details></li></ul>`
    ),
  'nested bulleted lists beside a toggle': () =>
    page(
      `<ul class="bulleted-list"><li>Topic<ul class="bulleted-list"><li>Detail one</li><li>Detail two<ul class="bulleted-list"><li>Deeper detail</li></ul></li></ul></li></ul><ul class="toggle">${toggleItem('Question one', 'Answer one')}</ul>`
    ),
  ...Object.fromEntries(
    [
      'src/test/fixtures/Toggles test 2cd7ab29a11e80bea100ed002a880884.html',
      'src/test/fixtures/Nested Toggles.html',
      'src/test/fixtures/nested-toggle-test.html',
      'src/test/fixtures/notion-new-export-nested.html',
      'src/test/fixtures/notion-toggle-under-bullet.html',
      'src/test/fixtures/toggle-with-bullets-and-nested-toggle.html',
      'src/lib/parser/__fixtures__/notion-details-toggle-2026.html',
      'src/lib/parser/__fixtures__/notion-nested-toggle-2026-capitals.html',
      'src/lib/parser/__fixtures__/notion-html-2024/index.html',
    ].map((relative) => [
      relative,
      () => fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8'),
    ])
  ),
};

export const TOGGLE_LIST_OPTIONS: Record<string, Record<string, string>> = {
  defaults: {},
  'all off': { all: 'false' },
  'max one toggle per card off': { 'max-one-toggle-per-card': 'false' },
  'cloze off': { cloze: 'false' },
};

export interface CapturedCard {
  name: string;
  back: string;
  guid: string | undefined;
  notionId: string | undefined;
}

export async function captureCards(
  html: string,
  options: Record<string, string>
): Promise<CapturedCard[]> {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'Toggles.html',
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      ...options,
    }),
    files: [{ name: 'Toggles.html', contents: html }],
    noLimits: true,
    workspace,
    uploadIdentity: { owner: TOGGLES_IN_ONE_LIST_OWNER, ledger: {} },
  });
  await parser.writeDeckInfo(workspace);
  return parser.payload.flatMap((deck) =>
    deck.cards.map((card) => ({
      name: card.name,
      back: card.back,
      guid: card.guid,
      notionId: card.notionId,
    }))
  );
}

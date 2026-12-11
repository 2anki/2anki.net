import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { UploadIdentityLedger } from '../lib/anki/uploadCardIdentity';
import type { DeckParser } from '../lib/parser/DeckParser';
import type Note from '../lib/parser/Note';
import type CardOption from '../lib/parser/Settings/CardOption';
import type Workspace from '../lib/parser/WorkSpace';

export const BASELINE_OWNER = 7;

export const EDITED_FINGERPRINT = 'every-answer-edited';

export const BASELINE_OPTIONS: Readonly<
  Record<string, Record<string, string>>
> = {
  defaults: {},
  inputClozeOn: { 'enable-input': 'true' },
  inputClozeOff: { 'enable-input': 'true', cloze: 'false' },
  inputMcq: { 'enable-input': 'true', 'mcq-enabled': 'true' },
  inputClozeFromContent: {
    'enable-input': 'true',
    'cloze-from-toggle-content': 'true',
  },
  inputGroupedCloze: {
    'enable-input': 'true',
    'group-cloze-per-toggle': 'true',
  },
  inputOverlappingCloze: {
    'enable-input': 'true',
    'overlapping-cloze': 'show-all',
  },
};

export interface BaselineModules {
  DeckParser: typeof DeckParser;
  CardOption: typeof CardOption;
  Workspace: typeof Workspace;
  hashSourceKey: (filename: string) => string;
  uploadIdentityFingerprint: (card: Note) => string;
}

export interface BaselineFile {
  name: string;
  contents: string;
}

export interface BaselineCard {
  contentKey: string;
  key: string;
  first: string;
  replay: string;
  edited: string;
}

export interface BaselineRun {
  leaked: number[];
  cards: BaselineCard[];
}

function togglePage(toggles: Array<[string, string]>): string {
  const body = toggles
    .map(
      ([summary, back]) =>
        `<ul class="toggle"><li><details open=""><summary>${summary}</summary>${back}</details></li></ul>`
    )
    .join('');
  return `<html><head><title>Cells</title></head><body><article class="page sans"><header><h1 class="page-title">Cells</h1></header><div class="page-body">${body}</div></article></body></html>`;
}

export const SYNTHETIC_FILES: readonly BaselineFile[] = [
  {
    name: 'synthetic-sibling.html',
    contents: togglePage([
      [
        '<code>Ribosomes</code> build <strong>proteins</strong>',
        '<p>From amino acids.</p>',
      ],
      ['<code>Ribosomes</code> build proteins', '<p>In the cytoplasm.</p>'],
    ]),
  },
  {
    name: 'synthetic-sibling.md',
    contents:
      '## `Ribosomes` build **proteins**\n\nFrom amino acids.\n\n## `Ribosomes` build proteins\n\nIn the cytoplasm.\n',
  },
  {
    name: 'synthetic-shared-old-front.html',
    contents: togglePage([
      ['<code>A</code> is <strong>x</strong>', '<p>first</p>'],
      ['<code>A</code> is <strong>y</strong>', '<p>second</p>'],
      ['<code>A</code> is {{type:Input}}', '<p>typed by hand</p>'],
    ]),
  },
  {
    name: 'synthetic-mixed.html',
    contents: togglePage([
      ['<code>f{x}</code> is the <strong>image</strong>', '<p>b</p>'],
      ['{{c1::manual}} and <strong>bold</strong>', '<p>b</p>'],
      ['The basic unit of life is the <strong>cell</strong>', ''],
      ['<code>only code</code> here', '<p>back</p>'],
      ['Plain front', '<p>short</p>'],
      [
        'Protein synthesis',
        '<p><code>Ribosomes</code> build <strong>proteins</strong></p>',
      ],
      [
        'Mitosis, in order',
        '<ul><li><strong>Prophase</strong></li><li>Metaphase</li><li>Anaphase</li></ul>',
      ],
    ]),
  },
];

export function fixtureFiles(root: string): BaselineFile[] {
  const files: BaselineFile[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(html|md)$/.test(entry.name)) {
        files.push({
          name: path.relative(root, full),
          contents: fs.readFileSync(full, 'utf8'),
        });
      }
    }
  };
  walk(path.join(root, 'src/test/fixtures'));
  walk(path.join(root, 'src/lib/parser/__fixtures__'));
  return files.sort((a, b) => a.name.localeCompare(b.name));
}

function pythonCardType(card: Note): string {
  if (card.cloze) return 'cloze';
  if (card.mcq) return 'mcq';
  if (card.enableInput) return 'input';
  return 'basic';
}

function pythonGuidValue(card: Note): string {
  if (card.guidFront != null) {
    return card.guidFront;
  }
  const clozeModel = card.cloze && card.name.includes('{{c');
  if (!card.mcq && !clozeModel && card.enableInput && card.answer) {
    return card.name.replace('{{type:Input}}', '');
  }
  return card.name;
}

export function contentKey(deckName: string, card: Note): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        deckName,
        card.guidFront ?? card.name,
        pythonGuidValue(card),
        pythonCardType(card),
        card.back,
        card.frontEscaped === true,
        card.backEscaped === true,
      ])
    )
    .digest('hex')
    .slice(0, 16);
}

export function shippedLeakedTypedAnswer(card: Note): boolean {
  return (
    card.cloze &&
    card.enableInput &&
    card.name.includes('{{c') &&
    card.name.includes('{{type:Input}}')
  );
}

export interface ParsedCards {
  cards: Array<{ deckName: string; card: Note }>;
  keyByGuid: Map<string, string>;
}

export async function parseUpload(
  modules: BaselineModules,
  file: BaselineFile,
  options: Record<string, string>,
  ledger: UploadIdentityLedger
): Promise<ParsedCards> {
  const workspace = new modules.Workspace(true, 'fs');
  const name = path.basename(file.name);
  const parser = new modules.DeckParser({
    name,
    settings: new modules.CardOption({
      cherry: 'false',
      'embed-images': 'false',
      ...options,
    }),
    files: [{ name, contents: file.contents }],
    noLimits: true,
    workspace,
    uploadIdentity: { owner: BASELINE_OWNER, ledger },
  });
  await parser.writeDeckInfo(workspace);
  const keyByGuid = new Map<string, string>();
  for (const entry of parser.uploadIdentityEntries) {
    keyByGuid.set(entry.guid, entry.blockId);
  }
  return {
    cards: parser.payload.flatMap((deck) =>
      deck.cards.map((card) => ({ deckName: deck.name, card }))
    ),
    keyByGuid,
  };
}

export function ledgerOf(
  sourceKeyHash: string,
  rows: Array<{ key: string; guid: string; fingerprint: string }>
): UploadIdentityLedger {
  const ledger: UploadIdentityLedger = {};
  for (const row of rows) {
    if (row.key === '') continue;
    ledger[row.key] = {
      guid: row.guid,
      sourceKeyHash,
      fingerprint: row.fingerprint,
      contentChangedAt: 1,
    };
  }
  return ledger;
}

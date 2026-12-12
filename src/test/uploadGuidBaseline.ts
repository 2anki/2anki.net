import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { UploadIdentityLedger } from '../lib/anki/uploadCardIdentity';
import type { DeckParser } from '../lib/parser/DeckParser';
import type Note from '../lib/parser/Note';
import type CardOption from '../lib/parser/Settings/CardOption';
import type Workspace from '../lib/parser/WorkSpace';

export const BASELINE_PATH = 'src/test/fixtures/upload-guid-baseline.json';

export const BASELINE_OWNER = 7;

export const EDITED_FINGERPRINT = 'every-answer-edited';

const TYPED_ANSWER_MARKER = '{{type:Input}}';

export interface RunOptions {
  settings: Record<string, string>;
  cardLimit?: number;
}

export const FIXTURE_OPTIONS: Readonly<Record<string, RunOptions>> = {
  defaults: { settings: { 'embed-images': 'false' } },
  inputClozeOn: {
    settings: { 'embed-images': 'false', 'enable-input': 'true' },
  },
  inputClozeOff: {
    settings: {
      'embed-images': 'false',
      'enable-input': 'true',
      cloze: 'false',
    },
  },
  inputMcq: {
    settings: {
      'embed-images': 'false',
      'enable-input': 'true',
      'mcq-enabled': 'true',
    },
  },
  inputClozeFromContent: {
    settings: {
      'embed-images': 'false',
      'enable-input': 'true',
      'cloze-from-toggle-content': 'true',
    },
  },
  inputGroupedCloze: {
    settings: {
      'embed-images': 'false',
      'enable-input': 'true',
      'group-cloze-per-toggle': 'true',
    },
  },
  inputOverlappingCloze: {
    settings: {
      'embed-images': 'false',
      'enable-input': 'true',
      'overlapping-cloze': 'show-all',
    },
  },
  inputClozeOnOverTheLimit: {
    settings: { 'embed-images': 'false', 'enable-input': 'true' },
    cardLimit: 2,
  },
};

export const TABLE_OPTIONS: Readonly<Record<string, RunOptions>> = {
  inputClozeOn: { settings: { 'enable-input': 'true' } },
  inputClozeOnTagsOff: { settings: { 'enable-input': 'true', tags: 'false' } },
};

export interface BaselineFile {
  name: string;
  contents: string;
  withImage?: boolean;
}

export interface BaselineCard {
  card: string;
  leaked?: { front: string; back: string };
  key: string;
  first: string;
  replay?: string;
  edited?: string;
}

export interface BaselineRun {
  cards: BaselineCard[];
}

export interface Baseline {
  recordedFrom: string;
  fixtures: Record<string, string>;
  table: string[];
  runs: Record<string, BaselineRun | { error: string }>;
  anonymousApkgGuids: Record<string, string[]>;
}

export interface BaselineModules {
  DeckParser: typeof DeckParser;
  CardOption: typeof CardOption;
  Workspace: typeof Workspace;
  hashSourceKey: (filename: string) => string;
  uploadIdentityFingerprint: (card: Note) => string;
}

export function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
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
      ['<strong><code>x</code></strong> is great', '<p>b</p>'],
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
  {
    name: 'synthetic-rare-shapes.html',
    withImage: true,
    contents: togglePage([
      [
        '<code>x</code> and <strong>word <img src="pic.png"></strong>',
        '<p>b</p>',
      ],
      ['<code>x</code> and <strong><del>#inbold</del></strong>', '<p>b</p>'],
      ['<img src="pic.png"> <code>x</code> <strong>word</strong>', '<p>b</p>'],
    ]),
  },
  {
    name: 'synthetic-markdown-mix.md',
    contents: [
      '## **`x`** is great',
      '## `x` and **`z`**',
      '## **word** then `x`',
      '## `x` then **word** and **word**',
      '## `a` **b** `c` **d**',
    ]
      .map((title) => `${title}\n\nanswer\n`)
      .join('\n'),
  },
];

const OUTSIDE = [
  '',
  '<code>x</code>',
  '<code>f{x}</code>',
  'Text <code>a</code> and <code>b</code>',
  '<a href="https://example.com/p">link</a>',
  '<img src="pic.png">',
  '<del>#outside</del>',
  '<code>x</code> <img src="pic.png">',
  '<code>x</code> <del>#outside</del>',
  '<del><code>x</code></del>',
];

const BOLD = [
  'word',
  '<code>z</code>',
  'word <code>z</code>',
  '<img src="pic.png">',
  'word <img src="pic.png">',
  '<del>#inbold</del>',
  'word <del>#inbold</del>',
  '<a href="https://example.com/q">word</a>',
  '<em>word</em>',
  '<em><strong>word</strong></em>',
  ' ',
];

export function tableTitles(): string[] {
  const titles: string[] = [];
  for (const outside of OUTSIDE) {
    for (const bold of BOLD) {
      const strong = `<strong>${bold}</strong>`;
      titles.push(`${outside} ${strong}`.trim());
      titles.push(`${strong} ${outside}`.trim());
      titles.push(`${outside} ${strong} and ${strong}`.trim());
    }
  }
  return [...new Set(titles)];
}

export const TABLE_IMAGE = {
  name: 'pic.png',
  contents: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  ),
};

export function tableFile(title: string): BaselineFile {
  return {
    name: 'table.html',
    contents: togglePage([[title, '<p>answer</p>']]),
    withImage: true,
  };
}

export function fixtureFiles(root: string, names: string[]): BaselineFile[] {
  return names.map((name) => ({
    name,
    contents: fs.readFileSync(path.join(root, name), 'utf8'),
  }));
}

export function walkFixtureNames(root: string): string[] {
  const names: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(html|md)$/.test(entry.name)) {
        names.push(path.relative(root, full));
      }
    }
  };
  walk(path.join(root, 'src/test/fixtures'));
  walk(path.join(root, 'src/lib/parser/__fixtures__'));
  return names.sort((a, b) => a.localeCompare(b));
}

export function shippedTheMarkerInACloze(card: Note): boolean {
  return (
    card.cloze &&
    card.enableInput &&
    card.name.includes('{{c') &&
    card.name.includes(TYPED_ANSWER_MARKER)
  );
}

export function cardShape(card: Note): string {
  const fields = Object.entries(card)
    .filter(
      ([name, value]) =>
        name !== 'guid' && name !== 'mod' && value !== undefined
    )
    .sort(([a], [b]) => a.localeCompare(b));
  return shortHash(JSON.stringify(fields));
}

export interface ParsedUpload {
  cards: Note[];
  keyByGuid: Map<string, string>;
}

export async function parseUpload(
  modules: BaselineModules,
  file: BaselineFile,
  options: RunOptions,
  ledger: UploadIdentityLedger | null
): Promise<ParsedUpload> {
  const workspace = new modules.Workspace(true, 'fs');
  const name = path.basename(file.name);
  const parser = new modules.DeckParser({
    name,
    settings: new modules.CardOption({ cherry: 'false', ...options.settings }),
    files: file.withImage
      ? [{ name, contents: file.contents }, TABLE_IMAGE]
      : [{ name, contents: file.contents }],
    noLimits: options.cardLimit == null,
    cardLimit: options.cardLimit,
    workspace,
    uploadIdentity:
      ledger == null ? undefined : { owner: BASELINE_OWNER, ledger },
  });
  await parser.writeDeckInfo(workspace);
  const keyByGuid = new Map<string, string>();
  for (const entry of parser.uploadIdentityEntries) {
    keyByGuid.set(entry.guid, entry.blockId);
  }
  return {
    cards: parser.payload.flatMap((deck) => deck.cards),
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

export function runKey(source: string, combo: string): string {
  return `${source} :: ${combo}`;
}

export interface RunSpec {
  key: string;
  file: BaselineFile;
  options: RunOptions;
  reuploads: boolean;
}

export function runSpecs(fixtures: BaselineFile[]): RunSpec[] {
  const specs: RunSpec[] = [];
  for (const file of [...fixtures, ...SYNTHETIC_FILES]) {
    for (const [combo, options] of Object.entries(FIXTURE_OPTIONS)) {
      specs.push({
        key: runKey(file.name, combo),
        file,
        options,
        reuploads: true,
      });
    }
  }
  tableTitles().forEach((title, index) => {
    for (const [combo, options] of Object.entries(TABLE_OPTIONS)) {
      specs.push({
        key: runKey(`table #${index}`, combo),
        file: tableFile(title),
        options,
        reuploads: false,
      });
    }
  });
  return specs;
}

export async function recordRun(
  modules: BaselineModules,
  spec: RunSpec
): Promise<BaselineRun> {
  const first = await parseUpload(modules, spec.file, spec.options, {});
  const rows = first.cards.map((card) => ({
    key: first.keyByGuid.get(card.guid ?? '') ?? '',
    guid: card.guid ?? '',
    fingerprint: modules.uploadIdentityFingerprint(card),
  }));
  let replay: Note[] = [];
  let edited: Note[] = [];
  if (spec.reuploads) {
    const sourceKeyHash = modules.hashSourceKey(path.basename(spec.file.name));
    const replayLedger = ledgerOf(sourceKeyHash, rows);
    replay = (await parseUpload(modules, spec.file, spec.options, replayLedger))
      .cards;
    const editedLedger = ledgerOf(
      sourceKeyHash,
      rows.map((row) => ({ ...row, fingerprint: EDITED_FINGERPRINT }))
    );
    edited = (await parseUpload(modules, spec.file, spec.options, editedLedger))
      .cards;
  }
  return {
    cards: first.cards.map((card, index) => ({
      card: cardShape(card),
      ...(shippedTheMarkerInACloze(card)
        ? {
            leaked: { front: shortHash(card.name), back: shortHash(card.back) },
          }
        : {}),
      key: rows[index].key,
      first: card.guid ?? '',
      ...(spec.reuploads
        ? { replay: replay[index].guid ?? '', edited: edited[index].guid ?? '' }
        : {}),
    })),
  };
}

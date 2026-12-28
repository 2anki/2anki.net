import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';

const python = vi.hoisted(() => ({ refusedInput: null as string | null }));

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}

    async run(): Promise<string> {
      const payload = fs.readFileSync(
        path.join(this.currentDirectory, 'deck_info.json'),
        'utf8'
      );
      const [deck] = JSON.parse(payload) as { name: string; id: number }[];
      const apkgPath = path.join(
        this.currentDirectory,
        `${deck.name}-${deck.id}.apkg`
      );
      fs.writeFileSync(apkgPath, payload);
      return apkgPath;
    }

    async runBatch(
      entries: { input: string; output: string }[]
    ): Promise<string[]> {
      return entries.flatMap((entry) => {
        const payload = fs.readFileSync(entry.input, 'utf8');
        if (
          python.refusedInput != null &&
          payload.includes(python.refusedInput)
        )
          return [];
        fs.writeFileSync(entry.output, payload);
        return [entry.output];
      });
    }
  },
}));

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';
import { wordLayouts } from '../../test/fakes/wordQuestionAnswerDocx';

interface BuiltDeck {
  name: string;
  guidDeckName?: string;
  cards: { name: string; back: string }[];
}

const page = (title: string, questions: string[]) =>
  strToU8(
    `<html><head><title>${title}</title></head><body><ul class="toggle">${questions
      .map(
        (question) =>
          `<li><details><summary>${question}</summary><p>Answer</p></details></li>`
      )
      .join('')}</ul></body></html>`
  );
const word = () =>
  new Uint8Array(wordLayouts.questionThenAnswerParagraphs() as Buffer);
const other = () => page('Other', ['Which other?']);

describe('decks of one zip that end up with the same name', () => {
  const environment = { ...process.env };
  const workspaces: Workspace[] = [];

  beforeEach(() => {
    setupTests();
    python.refusedInput = null;
    delete process.env.SKIP_CREATE_DECK;
    process.env.MAX_PYTHON_WORKERS = '2';
    process.env.CONVERSION_WORKERS = '1';
  });

  afterEach(() => {
    process.env = { ...environment };
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function convertZip(files: [string, Uint8Array][]) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const { packages, warnings } = await getPackagesFromZip(
      Buffer.from(zipSync(Object.fromEntries(files))),
      true,
      new CardOption(CardOption.LoadDefaultOptions()),
      workspace
    );
    const decks = packages.map((pkg) => {
      const apkgPath = pkg.apkgPath as string;
      const [deck] = JSON.parse(
        fs.readFileSync(apkgPath, 'utf8')
      ) as BuiltDeck[];
      return {
        file: path.basename(apkgPath),
        folder: path.dirname(apkgPath),
        packageName: pkg.name,
        cardCount: pkg.cardCount,
        questions: deck.cards.map((card) => card.name),
        guidDeckName: deck.guidDeckName,
      };
    });
    const delivered = fs
      .readdirSync(workspace.location)
      .filter((name) => name.endsWith('.apkg'))
      .sort();
    return { decks, delivered, warnings, workspace };
  }

  async function wordAlone() {
    const { decks } = await convertZip([['Biology.docx', word()]]);
    return decks[0];
  }

  const markdownPage = strToU8(
    '# Biology\n\n- Which page?\n  - The Markdown one\n'
  );
  const htmlPage = page('Biology', ['Which page?']);

  it.each<[string, [string, Uint8Array][]]>([
    [
      'an HTML page after the Word file',
      [
        ['Biology.docx', word()],
        ['week1.html', htmlPage],
        ['other.html', other()],
      ],
    ],
    [
      'an HTML page before the Word file',
      [
        ['week1.html', htmlPage],
        ['Biology.docx', word()],
        ['other.html', other()],
      ],
    ],
    [
      'a Markdown page after the Word file',
      [
        ['Biology.docx', word()],
        ['week1.md', markdownPage],
        ['other.html', other()],
      ],
    ],
    [
      'a Markdown page before the Word file',
      [
        ['week1.md', markdownPage],
        ['Biology.docx', word()],
        ['other.html', other()],
      ],
    ],
    [
      'a page built in the other batch',
      [
        ['Biology.docx', word()],
        ['other.html', other()],
        ['week1.html', htmlPage],
      ],
    ],
  ])('keeps both decks for %s', async (_label, files) => {
    const alone = await wordAlone();
    const { decks, delivered, warnings, workspace } = await convertZip(files);

    expect(decks.map((deck) => deck.packageName).sort()).toEqual([
      'Biology.apkg',
      'Biology.apkg',
      'Other.apkg',
    ]);
    expect(decks.map((deck) => deck.file).sort()).toEqual(delivered);
    expect(delivered).toEqual([
      'Biology (2).apkg',
      'Biology.apkg',
      'Other.apkg',
    ]);
    expect(new Set(decks.map((deck) => deck.folder))).toEqual(
      new Set([path.resolve(workspace.location)])
    );

    const fromWord = decks.find((deck) => deck.guidDeckName != null);
    expect(fromWord).toMatchObject({
      cardCount: alone.cardCount,
      questions: alone.questions,
      guidDeckName: 'Biology.docx.html',
    });
    const fromPage = decks.find(
      (deck) => deck.packageName === 'Biology.apkg' && deck !== fromWord
    );
    expect(fromPage).toMatchObject({ cardCount: 1 });
    expect(fromPage?.questions[0]).toContain('Which page?');
    expect(warnings).toEqual([]);
  });

  it('keeps every deck of pages that share a title', async () => {
    const { decks, delivered } = await convertZip([
      ['week1.html', page('Biology', ['First A?', 'First B?'])],
      ['week2.html', page('Biology', ['Second A?'])],
      ['week3.html', page('Biology', ['Third A?', 'Third B?', 'Third C?'])],
      ['week4.html', page('Biology', ['Fourth A?'])],
    ]);

    expect(
      decks.map((deck) => [deck.cardCount, deck.questions.join(' ')])
    ).toEqual([
      [2, expect.stringMatching(/First A\?.*First B\?/)],
      [1, expect.stringContaining('Second A?')],
      [3, expect.stringMatching(/Third A\?.*Third B\?.*Third C\?/)],
      [1, expect.stringContaining('Fourth A?')],
    ]);
    expect(delivered).toEqual([
      'Biology (2).apkg',
      'Biology (3).apkg',
      'Biology (4).apkg',
      'Biology.apkg',
    ]);
    expect(decks.map((deck) => deck.file).sort()).toEqual(delivered);
  });

  it('rebuilds a deck the batch skipped when another one has its name', async () => {
    python.refusedInput = 'Which page?';
    const { decks, delivered } = await convertZip([
      ['Biology.docx', word()],
      ['week1.html', htmlPage],
      ['other.html', other()],
    ]);

    expect(delivered).toHaveLength(3);
    expect(decks.map((deck) => deck.file).sort()).toEqual(delivered);
    const rebuilt = decks.filter((deck) =>
      deck.questions.some((question) => question.includes('Which page?'))
    );
    expect(rebuilt).toMatchObject([
      { packageName: 'Biology.apkg', cardCount: 1 },
    ]);
  });

  it('leaves the file names of decks that do not clash clean', async () => {
    const { delivered } = await convertZip([
      ['Biology.docx', word()],
      ['week1.html', page('Chemistry', ['Which page?'])],
      ['other.html', other()],
    ]);

    expect(delivered).toEqual(['Biology.apkg', 'Chemistry.apkg', 'Other.apkg']);
  });
});

import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';

const { mockStreamFn } = vi.hoisted(() => ({ mockStreamFn: vi.fn() }));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn, create: vi.fn() } };
    }),
  };
});

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('node:child_process', async (importActual) =>
  (await import('../../test/fakes/fakeBsdtar')).childProcessWithFakeBsdtar(
    await importActual()
  )
);

import { getPackagesFromZip } from './getPackagesFromZip';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { fakeBsdtar, resetFakeBsdtar } from '../../test/fakes/fakeBsdtar';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';

const PAGE = `<html><head><title>Cells</title></head><body>
<details><summary>What holds DNA?</summary><p>The nucleus</p></details>
<img src="cell.png"/>
</body></html>`;
const PAGE_WITH_IMAGE_ANSWER = `<html><head><title>Cells</title></head><body>
<details><summary>What holds DNA?</summary><p>The nucleus</p><img src="cell.png"/></details>
</body></html>`;
const APPLE_DOUBLE =
  '<html><body><p>APPLEDOUBLE resource fork</p></body></html>';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const CLAUDE_DECK = JSON.stringify([
  { deck: 'Cells', cards: [{ q: 'What holds DNA?', a: 'The nucleus' }] },
]);

function endOfCentralDirectoryOffset(zip: Uint8Array): number {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  return view.getUint32(zip.length - 22 + 16, true);
}

function cutBeforeItsFileIndex(entries: Record<string, Uint8Array>) {
  const zip = zipSync(entries);
  return zip.slice(0, endOfCentralDirectoryOffset(zip));
}

function settings(claude: boolean): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': claude ? 'true' : 'false',
  });
}

describe('getPackagesFromZip: which recovered entries the fallback keeps', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  beforeEach(() => {
    setupTests();
    resetAiBudgetEdge();
    resetFakeBsdtar();
    resetInflightReservations();
    mockStreamFn.mockReset();
    mockStreamFn.mockReturnValue({
      on: vi.fn().mockReturnThis(),
      finalMessage: vi.fn().mockResolvedValue({
        content: [{ type: 'text', text: CLAUDE_DECK }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    });
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  function newWorkspace(): Workspace {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return workspace;
  }

  function filesUnder(root: string): string[] {
    return fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(root, path.join(entry.parentPath, entry.name))
      );
  }

  function mediaInBuiltDecks(root: string): unknown[] {
    return filesUnder(root)
      .filter((name) => path.basename(name) === 'deck_info.json')
      .flatMap((name) => {
        const decks = JSON.parse(
          fs.readFileSync(path.join(root, name), 'utf8')
        ) as Array<{ cards: Array<{ media: unknown[] }> }>;
        return decks.flatMap((deck) =>
          deck.cards.flatMap((card) => card.media)
        );
      });
  }

  it('sends no Mac resource-fork entry to Claude', async () => {
    const zip = cutBeforeItsFileIndex({
      '__MACOSX/Notes/._Cells.html': strToU8(APPLE_DOUBLE),
      '._Cells.html': strToU8(APPLE_DOUBLE),
      'Notes/Cells.html': strToU8(PAGE),
    });

    const result = await getPackagesFromZip(
      zip,
      true,
      settings(true),
      newWorkspace()
    );

    expect(fakeBsdtar.archives).toHaveLength(1);
    expect(mockStreamFn).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(mockStreamFn.mock.calls[0][0].messages);
    expect(sent).toContain('The nucleus');
    expect(sent).not.toContain('APPLEDOUBLE');
    expect(result.warnings).toContain('zip-partly-recovered');
  });

  it('drops a recovered entry whose backslash name climbs out of the archive', async () => {
    const workspace = newWorkspace();
    const zip = cutBeforeItsFileIndex({
      'Notes/Cells.html': strToU8(PAGE),
      '..\\x.png': PNG_BYTES,
    });

    const result = await getPackagesFromZip(
      zip,
      false,
      settings(false),
      workspace
    );

    expect(fakeBsdtar.archives).toHaveLength(1);
    expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([1]);
    expect(
      filesUnder(workspace.location).filter((name) => name.includes('x.png'))
    ).toEqual([]);
  });

  it('names a deck from a root markdown file with no heading as an intact zip does', async () => {
    const entries = {
      'notes.md': strToU8('- What holds DNA?\n  - The nucleus\n'),
    };
    const namesFrom = async (zip: Uint8Array) =>
      (
        await getPackagesFromZip(zip, false, settings(false), newWorkspace())
      ).packages.map((pkg) => pkg.name);

    const recovered = await namesFrom(cutBeforeItsFileIndex(entries));

    expect(recovered).toEqual(await namesFrom(zipSync(entries)));
    expect(recovered).toHaveLength(1);
    expect(fakeBsdtar.archives).toHaveLength(1);
    expect(recovered.join()).not.toContain('/tmp');
  });

  it('embeds a root image beside a root page in the built deck', async () => {
    const workspace = newWorkspace();
    const zip = cutBeforeItsFileIndex({
      'page.html': strToU8(PAGE_WITH_IMAGE_ANSWER),
      'cell.png': PNG_BYTES,
    });

    const result = await getPackagesFromZip(
      zip,
      false,
      settings(false),
      workspace
    );

    expect(fakeBsdtar.archives).toHaveLength(1);
    expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([1]);
    expect(mediaInBuiltDecks(workspace.location)).toHaveLength(1);
  });
});

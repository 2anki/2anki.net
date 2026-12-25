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
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const CLAUDE_DECK = JSON.stringify([
  { deck: 'Cells', cards: [{ q: 'What holds DNA?', a: 'The nucleus' }] },
]);

function endOfCentralDirectoryOffset(zip: Uint8Array): number {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  return view.getUint32(zip.length - 22 + 16, true);
}

function zipCutBeforeItsFileIndex(): Uint8Array {
  const zip = zipSync({
    'Notes/Cells.html': strToU8(PAGE),
    'Notes/cell.png': PNG_BYTES,
  });
  return zip.slice(0, endOfCentralDirectoryOffset(zip));
}

function settings(claude: boolean): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': claude ? 'true' : 'false',
  });
}

describe('getPackagesFromZip: a zip only the fallback reader opens', () => {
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

  it.each([
    ['a subscriber', true, {}],
    ['a credit buyer', false, { userId: 7, boughtCredits: true }],
  ])(
    'sends the recovered page to Claude for %s and builds the deck with its image',
    async (_who, paying, credits) => {
      const workspace = newWorkspace();
      const { userId = null, ...options } = credits as {
        userId?: number;
        boughtCredits?: boolean;
      };

      const result = await getPackagesFromZip(
        zipCutBeforeItsFileIndex(),
        paying,
        settings(true),
        workspace,
        undefined,
        userId,
        options
      );

      expect(fakeBsdtar.archives).toHaveLength(1);
      expect(mockStreamFn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(mockStreamFn.mock.calls[0][0].messages)).toContain(
        'The nucleus'
      );
      expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([1]);
      expect(result.warnings).toContain('zip-partly-recovered');
      expect(filesUnder(workspace.location)).toEqual(
        expect.arrayContaining(['Notes/Cells.html', 'Notes/cell.png'])
      );
    }
  );

  it.each([
    ['a subscriber', true],
    ['a free user', false],
  ])(
    'builds the deck from the recovered page without Claude for %s',
    async (_who, paying) => {
      const result = await getPackagesFromZip(
        zipCutBeforeItsFileIndex(),
        paying,
        settings(false),
        newWorkspace()
      );

      expect(fakeBsdtar.archives).toHaveLength(1);
      expect(mockStreamFn).not.toHaveBeenCalled();
      expect(
        result.packages.map((pkg) => ({ name: pkg.name, cards: pkg.cardCount }))
      ).toEqual([{ name: 'Cells.apkg', cards: 1 }]);
      expect(result.warnings).toContain('zip-partly-recovered');
    }
  );

  it('opens a whole export part the fallback recovers from a cut-off zip', async () => {
    const part = zipSync({ 'Notes/Cells.html': strToU8(PAGE) });
    const outer = zipSync({ 'Export/ExportBlock-Part-1.zip': part });

    const result = await getPackagesFromZip(
      outer.slice(0, endOfCentralDirectoryOffset(outer)),
      false,
      settings(false),
      newWorkspace()
    );

    expect(
      result.packages.map((pkg) => ({ name: pkg.name, cards: pkg.cardCount }))
    ).toEqual([{ name: 'Cells.apkg', cards: 1 }]);
    expect(fakeBsdtar.archives).toHaveLength(1);
  });
});

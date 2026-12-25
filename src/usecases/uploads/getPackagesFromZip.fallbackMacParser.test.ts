import { vi } from 'vitest';
import fs from 'node:fs';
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
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';

const PAGE = `<html><head><title>Cells</title></head><body>
<details><summary>What holds DNA?</summary><p>The nucleus</p></details>
</body></html>`;
const APPLE_DOUBLE =
  '<html><head><title>Fork</title></head><body><details><summary>APPLEDOUBLE</summary><p>resource fork</p></details></body></html>';

const MAC_ZIP_ENTRIES = {
  '__MACOSX/Notes/._Cells.html': strToU8(APPLE_DOUBLE),
  '._Cells.html': strToU8(APPLE_DOUBLE),
  'Notes/Cells.html': strToU8(PAGE),
};

function endOfCentralDirectoryOffset(zip: Uint8Array): number {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  return view.getUint32(zip.length - 22 + 16, true);
}

function cutBeforeItsFileIndex(entries: Record<string, Uint8Array>) {
  const zip = zipSync(entries);
  return zip.slice(0, endOfCentralDirectoryOffset(zip));
}

describe('getPackagesFromZip: a damaged Mac zip on the parser path', () => {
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
    mockStreamFn.mockReset();
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function decksFrom(zip: Uint8Array) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const settings = new CardOption({
      ...CardOption.LoadDefaultOptions(),
      'claude-ai-flashcards': 'false',
    });
    const result = await getPackagesFromZip(zip, false, settings, workspace);
    return result.packages.map((pkg) => ({
      name: pkg.name,
      cardCount: pkg.cardCount,
    }));
  }

  it('parses no Mac resource-fork entry, the same as an intact zip', async () => {
    const recovered = await decksFrom(cutBeforeItsFileIndex(MAC_ZIP_ENTRIES));

    expect(recovered).toEqual(await decksFrom(zipSync(MAC_ZIP_ENTRIES)));
    expect(recovered).toEqual([{ name: expect.any(String), cardCount: 1 }]);
    expect(mockStreamFn).not.toHaveBeenCalled();
    expect(fakeBsdtar.archives).toHaveLength(1);
  });
});

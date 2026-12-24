import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../lib/claude/ClaudeService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/ClaudeService')
  >('../../../lib/claude/ClaudeService');
  return { ...actual, generateDeckInfo: vi.fn() };
});

vi.mock('../../../lib/claude/aiSpendGuard', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/aiSpendGuard')
  >('../../../lib/claude/aiSpendGuard');
  return {
    ...actual,
    getAiBudgetStatus: vi
      .fn()
      .mockResolvedValue({ exhausted: false, balance: null }),
  };
});

import { PrepareDeck } from './PrepareDeck';
import {
  bundledMediaName,
  generateDeckInfo,
} from '../../../lib/claude/ClaudeService';
import { getAiBudgetStatus } from '../../../lib/claude/aiSpendGuard';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import getDeckFilename from '../../../lib/anki/getDeckFilename';
import { setupTests } from '../../../test/configure-jest';

const LONG_STEM = '細胞生物学第三回講義ノート'.repeat(8).slice(0, 100);
const LONG_HTML = `${LONG_STEM}.html`;
const LONG_IMAGE = `${LONG_STEM}.png`;
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const PAGE = Buffer.from(
  '<html><body><h1>Cells</h1><p>The nucleus holds DNA.</p></body></html>'
);

type GeneratedDecks = Awaited<ReturnType<typeof generateDeckInfo>>;

function deck(name: string, media: { path: string; name: string }[] = []) {
  return {
    name,
    image: '',
    style: null,
    id: 1,
    settings: {},
    cards: [
      {
        name: 'What holds DNA?',
        back: 'The nucleus',
        tags: [],
        cloze: false,
        number: 0,
        enableInput: false,
        answer: '',
        media,
      },
    ],
  };
}

interface DeckInfoOnDisk {
  name: string;
  cards: { media: { path: string; name: string }[] }[];
}

function claudeOn(): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': 'true',
  });
}

describe('PrepareDeck: AI cards from an upload whose name is over 255 bytes', () => {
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
    vi.clearAllMocks();
    vi.mocked(generateDeckInfo).mockReset();
    vi.mocked(getAiBudgetStatus).mockResolvedValue({
      exhausted: false,
      balance: null,
    } as Awaited<ReturnType<typeof getAiBudgetStatus>>);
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

  function writtenDeckInfo(workspace: Workspace): DeckInfoOnDisk[] {
    return JSON.parse(
      fs.readFileSync(path.join(workspace.location, 'deck_info.json'), 'utf8')
    ) as DeckInfoOnDisk[];
  }

  it('is long enough to fail a 255-byte file name limit', () => {
    expect(Buffer.byteLength(LONG_HTML, 'utf8')).toBeGreaterThan(255);
  });

  it('converts a long-named page and names the package from the full upload name', async () => {
    vi.mocked(generateDeckInfo).mockResolvedValueOnce([
      deck('Nucleus'),
      deck('Membrane'),
    ] as unknown as GeneratedDecks);

    const result = await PrepareDeck({
      name: LONG_HTML,
      files: [{ name: LONG_HTML, contents: PAGE }],
      settings: claudeOn(),
      noLimits: true,
      workspace: newWorkspace(),
    });

    expect(generateDeckInfo).toHaveBeenCalledWith(
      PAGE.toString(),
      expect.anything(),
      undefined,
      undefined,
      undefined,
      expect.anything(),
      undefined,
      expect.objectContaining({ sourceFileName: LONG_HTML })
    );
    expect(result?.name).toBe(getDeckFilename(LONG_HTML));
  });

  it('keeps a long folder name as the full deck prefix', async () => {
    vi.mocked(generateDeckInfo).mockResolvedValueOnce([
      deck('Nucleus'),
    ] as unknown as GeneratedDecks);
    const workspace = newWorkspace();

    await PrepareDeck({
      name: 'cells.zip',
      files: [{ name: `${LONG_STEM}/Cells.html`, contents: PAGE }],
      settings: claudeOn(),
      noLimits: true,
      workspace,
    });

    expect(writtenDeckInfo(workspace).map((d) => d.name)).toEqual([
      `${LONG_STEM}::Nucleus`,
    ]);
  });

  it('bundles a long-named image from a file that exists in the workspace', async () => {
    const bundledName = bundledMediaName(LONG_IMAGE);
    vi.mocked(generateDeckInfo).mockResolvedValueOnce([
      deck('Nucleus', [{ path: LONG_IMAGE, name: bundledName }]),
    ] as unknown as GeneratedDecks);
    const workspace = newWorkspace();

    await PrepareDeck({
      name: 'Cells.html',
      files: [
        { name: 'Cells.html', contents: PAGE },
        { name: LONG_IMAGE, contents: PNG_BYTES },
      ],
      settings: claudeOn(),
      noLimits: true,
      workspace,
    });

    const [entry] = writtenDeckInfo(workspace)[0].cards[0].media;
    expect(entry.name).toBe(bundledName);
    expect(path.extname(entry.path)).toBe('.png');
    expect(
      Buffer.byteLength(path.basename(entry.path), 'utf8')
    ).toBeLessThanOrEqual(200);
    expect(fs.readFileSync(path.join(workspace.location, entry.path))).toEqual(
      PNG_BYTES
    );
  });

  it('keeps a short image path exactly as the deck builder was told', async () => {
    vi.mocked(generateDeckInfo).mockResolvedValueOnce([
      deck('Nucleus', [{ path: 'img/細胞.png', name: 'img_細胞.png' }]),
    ] as unknown as GeneratedDecks);
    const workspace = newWorkspace();

    await PrepareDeck({
      name: 'Cells.html',
      files: [
        { name: 'Cells.html', contents: PAGE },
        { name: 'img/細胞.png', contents: PNG_BYTES },
      ],
      settings: claudeOn(),
      noLimits: true,
      workspace,
    });

    expect(writtenDeckInfo(workspace)[0].cards[0].media).toEqual([
      { path: 'img/細胞.png', name: 'img_細胞.png' },
    ]);
    expect(
      fs.readFileSync(path.join(workspace.location, 'img/細胞.png'))
    ).toEqual(PNG_BYTES);
  });
});

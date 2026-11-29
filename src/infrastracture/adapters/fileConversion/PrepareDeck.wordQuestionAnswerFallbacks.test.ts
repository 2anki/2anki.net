import { vi, type Mock } from 'vitest';
import fs from 'node:fs';
import { zipSync } from 'fflate';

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
import { generateDeckInfo as generateDeckInfoImport } from '../../../lib/claude/ClaudeService';
import { getAiBudgetStatus as getAiBudgetStatusImport } from '../../../lib/claude/aiSpendGuard';
import { getPackagesFromZip } from '../../../usecases/uploads/getPackagesFromZip';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { CLAIM_INFERENCE_OFF } from '../../../lib/upload/heldCardOptions';
import { setupTests } from '../../../test/configure-jest';
import {
  QUESTION_ANSWER_PAIRS,
  wordLayouts,
} from '../../../test/fakes/wordQuestionAnswerDocx';

const generateDeckInfo = generateDeckInfoImport as unknown as Mock;
const getAiBudgetStatus = getAiBudgetStatusImport as unknown as Mock;

const PAIRED_FACES = QUESTION_ANSWER_PAIRS.map(([question, answer]) => [
  `<div class='toggle'>${question}</div>`,
  `<p>${answer}</p>`,
]);

const UNPAIRED_HTML = QUESTION_ANSWER_PAIRS.flat()
  .map((line) => `<p>${line}</p>`)
  .join('');

function claudeOn(extra: Record<string, string> = {}): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': 'true',
    ...extra,
  });
}

describe('PrepareDeck: Word question pairs when Claude was asked for', () => {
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
    getAiBudgetStatus.mockResolvedValue({ exhausted: false, balance: null });
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  function workspace(): Workspace {
    const created = new Workspace(true, 'fs');
    workspaces.push(created);
    return created;
  }

  async function convert(
    settings: CardOption,
    access: { noLimits: boolean; anonymousPassId?: number; aiGift?: 'only' }
  ) {
    const result = await PrepareDeck({
      name: 'notes.docx',
      files: [
        {
          name: 'notes.docx',
          contents: wordLayouts.questionThenAnswerParagraphs(),
        },
      ],
      settings,
      workspace: workspace(),
      ...access,
    });
    return (result?.deck ?? [])
      .flatMap((deck) => deck.cards)
      .map((card) => [card.name, card.back]);
  }

  it('pairs for a free account Claude is not allowed for', async () => {
    const faces = await convert(claudeOn(), { noLimits: false });
    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(faces).toEqual(PAIRED_FACES);
  });

  it('pairs when a signed-out preview from Claude comes back empty', async () => {
    generateDeckInfo.mockResolvedValueOnce([]);
    const faces = await convert(claudeOn(), {
      noLimits: true,
      anonymousPassId: 7,
      aiGift: 'only',
    });
    expect(generateDeckInfo).toHaveBeenCalledTimes(1);
    expect(generateDeckInfo.mock.calls[0][0]).toBe(UNPAIRED_HTML);
    expect(faces).toEqual(PAIRED_FACES);
  });

  it('pairs for a paying account out of AI credits', async () => {
    getAiBudgetStatus.mockResolvedValue({ exhausted: true, balance: 0 });
    const faces = await convert(claudeOn(), { noLimits: true });
    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(faces).toEqual(PAIRED_FACES);
  });

  it('pairs a held deck claimed with Claude forced off', async () => {
    const faces = await convert(claudeOn(CLAIM_INFERENCE_OFF), {
      noLimits: true,
    });
    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(faces).toEqual(PAIRED_FACES);
  });

  it('pairs a Word file in a zip for an account Claude is not allowed for', async () => {
    const zip = Buffer.from(
      zipSync({
        'notes.docx': new Uint8Array(
          wordLayouts.questionThenAnswerParagraphs()
        ),
      })
    );
    const result = await getPackagesFromZip(
      zip,
      false,
      claudeOn(),
      workspace()
    );
    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(
      result.packages.map(({ cardCount, blankBackCount }) => ({
        cardCount,
        blankBackCount,
      }))
    ).toEqual([{ cardCount: 3, blankBackCount: 0 }]);
  });
});

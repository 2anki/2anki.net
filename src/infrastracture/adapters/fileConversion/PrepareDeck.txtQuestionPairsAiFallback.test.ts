import { vi, type Mock } from 'vitest';
import fs from 'node:fs';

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
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { CLAIM_INFERENCE_OFF } from '../../../lib/upload/heldCardOptions';

const generateDeckInfo = generateDeckInfoImport as unknown as Mock;
const getAiBudgetStatus = getAiBudgetStatusImport as unknown as Mock;

const QUESTION_PAIRS = [
  'Q: Zorb shape?',
  'A: Round',
  '',
  'Q: Gax colour?',
  'A: Teal',
].join('\n');

const QUESTION_PAIR_FACES = [
  ['Zorb shape?', 'Round'],
  ['Gax colour?', 'Teal'],
];

const TERM_LINES = ['Zorb: round', 'Gax – teal'].join('\n');

const TERM_LINE_FACES = [
  ['Zorb', 'round'],
  ['Gax', 'teal'],
];

type Caller = Omit<Partial<Parameters<typeof PrepareDeck>[0]>, 'noLimits'> & {
  noLimits: boolean;
};

function heldWithClaudeOnRebuiltAtClaim(): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': 'true',
    ...CLAIM_INFERENCE_OFF,
  });
}

function claudeOn(): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': 'true',
  });
}

describe.each([
  ['Q: and A: pairs', QUESTION_PAIRS, QUESTION_PAIR_FACES],
  ['term lines', TERM_LINES, TERM_LINE_FACES],
])(
  'PrepareDeck: %s in a .txt when AI cards were asked for',
  (_shape, contents, expectedFaces) => {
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

    async function convert(caller: Caller = { noLimits: true }) {
      const workspace = new Workspace(true, 'fs');
      workspaces.push(workspace);
      const result = await PrepareDeck({
        name: 'quiz.txt',
        files: [{ name: 'quiz.txt', contents: Buffer.from(contents) }],
        settings: claudeOn(),
        workspace,
        ...caller,
      });
      return (result?.deck ?? [])
        .flatMap((deck) => deck.cards)
        .map((card) => [card.name, card.back]);
    }

    it('reads the pairs for a pass holder resuming an AI preview when the AI pass makes no cards', async () => {
      generateDeckInfo.mockResolvedValueOnce([]);

      const faces = await convert({ noLimits: true, anonymousPassId: 7 });

      expect(getAiBudgetStatus).toHaveBeenCalledWith(
        expect.objectContaining({ anonymousPassId: 7 })
      );
      expect(generateDeckInfo).toHaveBeenCalledTimes(1);
      expect(faces).toEqual(expectedFaces);
    });

    it.each<[string, Omit<Caller, 'noLimits'>]>([
      ['the free gift', { aiGift: 'only' }],
      ['bought credits', { boughtCredits: true }],
    ])(
      'cuts the pairs to the cards left this month for an account on %s when the AI pass makes no cards',
      async (_funding, credits) => {
        generateDeckInfo.mockResolvedValueOnce([]);

        const faces = await convert({
          noLimits: false,
          userId: 12345,
          cardLimit: 1,
          ...credits,
        });

        expect(generateDeckInfo).toHaveBeenCalledTimes(1);
        expect(faces).toEqual([expectedFaces[0]]);
      }
    );

    it('reads the pairs when the AI pass makes no cards', async () => {
      generateDeckInfo.mockResolvedValueOnce([]);

      const faces = await convert();

      expect(generateDeckInfo).toHaveBeenCalledTimes(1);
      expect(faces).toEqual(expectedFaces);
    });

    it('reads the pairs for a paying account out of AI credits', async () => {
      getAiBudgetStatus.mockResolvedValue({ exhausted: true, balance: 0 });

      const faces = await convert();

      expect(generateDeckInfo).not.toHaveBeenCalled();
      expect(faces).toEqual(expectedFaces);
    });

    it.each<[string, Caller, string[][]]>([
      [
        'a pass checkout claim',
        { noLimits: true, anonymousPassId: 7 },
        expectedFaces,
      ],
      [
        'a sign-up claim cut to the cards left',
        { noLimits: false, userId: 12345, cardLimit: 1 },
        [expectedFaces[0]],
      ],
      [
        'a plan-hold claim after paying',
        { noLimits: true, userId: 12345 },
        expectedFaces,
      ],
    ])(
      'rebuilds a held pairs .txt without AI for %s',
      async (_claim, caller, expected) => {
        const faces = await convert({
          ...caller,
          settings: heldWithClaudeOnRebuiltAtClaim(),
        });

        expect(generateDeckInfo).not.toHaveBeenCalled();
        expect(faces).toEqual(expected);
      }
    );
  }
);

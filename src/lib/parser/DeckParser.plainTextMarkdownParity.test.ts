import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import {
  PrepareDeck,
  prepareDeckInfoOnly,
} from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import { EmptyDeckError } from '../../usecases/jobs/EmptyDeckError';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const questionAnswerLabels = [
  'Q: What is the capital of France?',
  'A: Paris',
  '',
  'Q: What year did World War II end?',
  'A: 1945',
  '',
  'Q: Who wrote Hamlet?',
  'A: William Shakespeare',
].join('\n');

const numberedQuestions = [
  '1. What is osmosis?',
  'Movement of water across a semipermeable membrane.',
  '2. What is diffusion?',
  'Movement of particles from high to low concentration.',
  '3. What is active transport?',
  'Movement against the concentration gradient using ATP.',
].join('\n');

const headedTermLines = [
  '# Pharmacology week 2',
  '',
  '## Beta blockers',
  'Propranolol - non-selective beta blocker',
  'Metoprolol - beta-1 selective blocker',
].join('\n');

const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

async function convert(
  name: string,
  contents: string,
  options: Record<string, string> = {}
) {
  const result = await PrepareDeck({
    name,
    files: [{ name, contents: Buffer.from(contents) }],
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      ...options,
    }),
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  const cards = (result?.deck ?? []).flatMap((deck) => deck.cards);
  return cards.map((card) => ({
    front: textOf(card.name),
    back: textOf(card.back),
  }));
}

describe('a .txt upload reads like the same text saved as .md', () => {
  it.each(['notes.txt', 'notes.md'])(
    'turns Q: and A: lines in %s into cards',
    async (name) => {
      const cards = await convert(name, questionAnswerLabels);

      expect(cards).toEqual([
        { front: 'What is the capital of France?', back: 'Paris' },
        { front: 'What year did World War II end?', back: '1945' },
        { front: 'Who wrote Hamlet?', back: 'William Shakespeare' },
      ]);
    }
  );

  it.each(['notes.txt', 'notes.md'])(
    'turns numbered questions with the answer on the next line in %s into cards',
    async (name) => {
      const cards = await convert(name, numberedQuestions);

      expect(cards.map((card) => card.back)).toEqual([
        'Movement of water across a semipermeable membrane.',
        'Movement of particles from high to low concentration.',
        'Movement against the concentration gradient using ATP.',
      ]);
    }
  );

  it('reads numbered questions in a .txt with nested bullet points switched off', async () => {
    const cards = await convert('notes.txt', numberedQuestions, {
      'markdown-nested-bullet-points': 'false',
    });

    expect(cards).toHaveLength(3);
  });

  it('keeps one card per term line in a .txt the plain-text reader already splits', async () => {
    const cards = await convert('notes.txt', headedTermLines);

    expect(cards).toEqual([
      { front: 'Propranolol', back: 'non-selective beta blocker' },
      { front: 'Metoprolol', back: 'beta-1 selective blocker' },
    ]);
  });

  it('reads Q: and A: lines in a .txt inside a zip without a separate build', async () => {
    const result = await prepareDeckInfoOnly(
      {
        name: 'notes.txt',
        files: [
          { name: 'notes.txt', contents: Buffer.from(questionAnswerLabels) },
        ],
        settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
        noLimits: true,
        workspace: new Workspace(true, 'fs'),
      },
      new Workspace(true, 'fs'),
      new Workspace(true, 'fs')
    );

    expect(result.needsIndividualBuild).toBe(false);
    expect(result.cardCount).toBe(3);
  });

  it('does not turn a .txt bullet list with no answers into front-only cards', async () => {
    const bullets =
      '- The cell membrane controls what enters the cell\n- Mitochondria produce ATP\n- The nucleus stores DNA';

    const error = await convert('notes.txt', bullets).catch(
      (thrown: unknown) => thrown
    );

    expect(error).toBeInstanceOf(EmptyDeckError);
  });

  it('still reports a prose .txt as text with no card shape', async () => {
    const prose =
      'The cell membrane controls what enters the cell.\n\nMitochondria produce ATP through respiration.';

    const error = await convert('notes.txt', prose).catch(
      (thrown: unknown) => thrown
    );

    expect(error).toBeInstanceOf(EmptyDeckError);
    expect(error).toMatchObject({
      reason: 'no_toggles',
      sourceFormat: undefined,
    });
  });
});

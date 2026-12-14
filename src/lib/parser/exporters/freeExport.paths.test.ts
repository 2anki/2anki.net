import { vi } from 'vitest';

const generateDeckInfoMock = vi.hoisted(() =>
  vi.fn<typeof import('../../claude/ClaudeService').generateDeckInfo>()
);

vi.mock('../../claude/ClaudeService', async (importActual) => {
  const actual =
    await importActual<typeof import('../../claude/ClaudeService')>();
  return { ...actual, generateDeckInfo: generateDeckInfoMock };
});

import CardOption from '../Settings';
import Workspace from '../WorkSpace';
import CustomExporter from './CustomExporter';
import type Deck from '../Deck';
import { expandCompactDeckInfo } from '../../claude/ClaudeService';
import { exportSubdeckApkg } from '../../../services/mcp/buildSubdeckDecks';
import { PrepareDeck } from '../../../infrastracture/adapters/fileConversion/PrepareDeck';

describe('free export flag outside the upload parser', () => {
  let exported: Array<boolean | undefined>;

  beforeEach(() => {
    generateDeckInfoMock.mockReset();
    exported = [];
    vi.spyOn(CustomExporter.prototype, 'save').mockImplementation(
      async function (this: CustomExporter) {
        return Buffer.from('apkg');
      }
    );
    const configure = CustomExporter.prototype.configure;
    vi.spyOn(CustomExporter.prototype, 'configure').mockImplementation(
      function (this: CustomExporter, payload: Deck[], exportAs) {
        configure.call(this, payload, exportAs);
        exported.push(...payload.map((deck) => deck.freeExport));
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['free', true],
    ['paying', false],
  ])('follows a %s account on connector subdecks', async (_name, isFree) => {
    await exportSubdeckApkg(
      'Title',
      [{ deck: 'Part', cards: [{ front: 'Question', back: 'Answer' }] }],
      { isFree }
    );

    expect(exported.length).toBeGreaterThan(0);
    expect(new Set(exported)).toEqual(new Set([isFree]));
  });

  it.each([
    ['free account spending credits', false],
    ['paying account', true],
  ])('follows a %s on an AI conversion', async (_name, noLimits) => {
    generateDeckInfoMock.mockResolvedValueOnce(
      expandCompactDeckInfo(
        [{ deck: 'AI deck', cards: [{ q: 'Question', a: 'Answer' }] }],
        [],
        ''
      )
    );

    await PrepareDeck({
      name: 'ai.html',
      files: [{ name: 'ai.html', contents: Buffer.from('<p>Notes</p>') }],
      settings: new CardOption({ 'claude-ai-flashcards': 'true' }),
      noLimits,
      boughtCredits: !noLimits,
      workspace: new Workspace(true, 'fs'),
      userId: null,
    });

    expect(generateDeckInfoMock).toHaveBeenCalledTimes(1);
    expect(exported).toEqual([!noLimits]);
  });
});

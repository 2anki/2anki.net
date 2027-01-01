import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('./convertImageToHTML', () => ({
  convertImageToHTML: vi.fn(),
}));

vi.mock('../../../lib/anki/CardGenerator', async () => {
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  return {
    __esModule: true,
    default: class FakePythonCardGenerator {
      constructor(private readonly currentDirectory: string) {}

      async run(): Promise<string> {
        const apkgPath = nodePath.join(this.currentDirectory, 'deck.apkg');
        nodeFs.writeFileSync(apkgPath, 'apkg');
        return nodeFs.realpathSync(apkgPath);
      }

      async runBatch(
        entries: { input: string; output: string }[]
      ): Promise<string[]> {
        return entries.map((entry) => {
          nodeFs.writeFileSync(entry.output, 'apkg');
          return entry.output;
        });
      }
    },
  };
});

import { PrepareDeck } from './PrepareDeck';
import { convertImageToHTML } from './convertImageToHTML';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { MULTI_TOGGLE_LIST_PAGES } from '../../../lib/parser/__fixtures__/togglesInOneListPages';

const convertImageToHTMLMock = vi.mocked(convertImageToHTML);

describe('PrepareDeck: several toggles in one list from the image quiz', () => {
  const workspaces: Workspace[] = [];

  beforeEach(() => {
    setupTests();
  });

  afterEach(() => {
    convertImageToHTMLMock.mockReset();
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  it('gives one card per toggle when the model replies with several toggles in one ul.toggle', async () => {
    convertImageToHTMLMock.mockResolvedValue(
      MULTI_TOGGLE_LIST_PAGES['ul.toggle in a page body']
    );
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);

    const result = await PrepareDeck({
      name: 'quiz.png',
      files: [{ name: 'quiz.png', contents: Buffer.from('png-bytes') }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'image-quiz-html-to-anki': 'true',
      }),
      noLimits: true,
      workspace,
    });

    expect(convertImageToHTMLMock).toHaveBeenCalledTimes(1);
    expect(result?.cardCount).toBe(3);
    expect(
      (result?.deck ?? []).flatMap((deck) =>
        deck.cards.map(({ name, back }) => ({ name, back }))
      )
    ).toEqual([
      {
        name: "<div class='toggle'>Question one</div>",
        back: '<p>Answer one</p>',
      },
      {
        name: "<div class='toggle'>Question two</div>",
        back: '<p>Answer two</p>',
      },
      {
        name: "<div class='toggle'>Question three</div>",
        back: '<p>Answer three</p>',
      },
    ]);
  });

  it('reads a photo for an upload that may fall back to the gift on the same gift as the rest of the upload', async () => {
    convertImageToHTMLMock.mockResolvedValue(
      MULTI_TOGGLE_LIST_PAGES['ul.toggle in a page body']
    );
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);

    await PrepareDeck({
      name: 'quiz.png',
      files: [{ name: 'quiz.png', contents: Buffer.from('png-bytes') }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'image-quiz-html-to-anki': 'true',
      }),
      noLimits: true,
      workspace,
      userId: 46,
      aiGift: 'fallback',
    });

    expect(convertImageToHTMLMock).toHaveBeenCalledWith(
      expect.any(String),
      {
        userId: 46,
        anonymousPassId: null,
        requestId: undefined,
        aiGift: 'fallback',
        boughtCredits: false,
      },
      expect.objectContaining({ id: 'anthropic' })
    );
  });

  it('hands every photo of one upload the provider it resolved once before the reads', async () => {
    convertImageToHTMLMock.mockResolvedValue(
      MULTI_TOGGLE_LIST_PAGES['ul.toggle in a page body']
    );
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);

    await PrepareDeck({
      name: 'quiz.zip',
      files: [
        { name: 'quiz-1.png', contents: Buffer.from('png-bytes-1') },
        { name: 'quiz-2.png', contents: Buffer.from('png-bytes-2') },
      ],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'image-quiz-html-to-anki': 'true',
      }),
      noLimits: true,
      workspace,
      userId: 46,
    });

    const providers = convertImageToHTMLMock.mock.calls.map(
      ([, , provider]) => provider
    );
    expect(providers).toHaveLength(2);
    expect(providers[0]).toMatchObject({ id: 'anthropic' });
    expect(providers[1]).toBe(providers[0]);
  });
});

import fs from 'fs';
import path from 'path';
import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import CustomExporter from './exporters/CustomExporter';
import {
  captureInMemoryBatchBuild,
  captureNestedMarkdownBuild,
  captureSpilledZipBuild,
} from './__fixtures__/captureHotPathOutput';
import {
  buildHotPathEntries,
  HOT_PATH_PAGE,
  SMALL_HOT_PATH_EXPORT,
} from './__fixtures__/hotPathExport';

const golden = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '__fixtures__', 'hotPath-golden.json'),
    'utf8'
  )
);

beforeEach(() => {
  setupTests();
  process.env.SKIP_CREATE_DECK = 'true';
});

afterEach(() => {
  vi.restoreAllMocks();
});

const inMemoryParser = () => {
  const files = Object.entries(buildHotPathEntries(SMALL_HOT_PATH_EXPORT)).map(
    ([name, bytes]) => ({
      name,
      contents: name.endsWith('.html')
        ? Buffer.from(bytes).toString('utf8')
        : Buffer.from(bytes),
    })
  );
  return new DeckParser({
    name: HOT_PATH_PAGE,
    settings: new CardOption(CardOption.LoadDefaultOptions()),
    files,
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
};

describe('DeckParser hot path output matches the recorded golden', () => {
  it('builds a spilled Notion export zip into the same deck and media', async () => {
    expect(await captureSpilledZipBuild(SMALL_HOT_PATH_EXPORT)).toEqual(
      golden.spilledZip
    );
  });

  it('builds in-memory files into a batch workspace with the same deck and media', async () => {
    expect(await captureInMemoryBatchBuild(SMALL_HOT_PATH_EXPORT)).toEqual(
      golden.inMemoryBatch
    );
  });

  it('builds nested markdown bullets with a repeated image into the same deck and media', async () => {
    expect(await captureNestedMarkdownBuild()).toEqual(golden.nestedMarkdown);
  });
});

describe('DeckParser hot path work per conversion', () => {
  it('writes media once per distinct referenced path however many cards repeat it', async () => {
    const addMedia = vi.spyOn(CustomExporter.prototype, 'addMedia');
    const parser = inMemoryParser();
    const html = Object.entries(buildHotPathEntries(SMALL_HOT_PATH_EXPORT))
      .filter(([name]) => name.endsWith('.html'))
      .map(([, bytes]) => Buffer.from(bytes).toString('utf8'))
      .join('');
    const distinctFoundPaths = new Set(
      [...html.matchAll(/<img src="([^"]+)"|<a href="([^"]+\.mp3)"/g)]
        .map((match) => match[1] ?? match[2])
        .filter((src) => !src.includes('missing-'))
    );

    await parser.build(parser.workspace);

    const referenced = new Set(
      parser.payload.flatMap((deck) => deck.cards.flatMap((card) => card.media))
    );
    expect(addMedia).toHaveBeenCalledTimes(distinctFoundPaths.size);
    expect(new Set(addMedia.mock.calls.map(([newName]) => newName))).toEqual(
      referenced
    );
  });

  it('logs missing images once per conversion with a count and a short sample', async () => {
    const parser = inMemoryParser();

    await parser.build(parser.workspace);

    const missingLogs = vi
      .mocked(console.debug)
      .mock.calls.map(([line]) => String(line))
      .filter((line) => line.includes('Missing relative'));
    expect(missingLogs.map((line) => JSON.parse(line))).toEqual([
      {
        hint: 'Missing relative paths',
        missingCount: SMALL_HOT_PATH_EXPORT.missingImageCount,
        missingSample: [
          'Hot Path 0a1b2c3d/missing-0.png',
          'Hot Path 0a1b2c3d/missing-1.png',
          'Hot Path 0a1b2c3d/missing-2.png',
        ],
        fileCount: parser.files.length,
      },
    ]);
  });

  it('keeps every id-less toggle and drops a repeated block id', () => {
    const html = [
      '<html><head><title>Dedup</title></head><body><div class="page-body">',
      '<ul id="same" class="toggle"><li><details><summary>First</summary><p>A</p></details></li></ul>',
      '<ul id="same" class="toggle"><li><details><summary>First again</summary><p>B</p></details></li></ul>',
      '<ul class="toggle"><li><details><summary>Twin</summary><p>C</p></details></li></ul>',
      '<ul class="toggle"><li><details><summary>Twin</summary><p>C</p></details></li></ul>',
      '</div></body></html>',
    ].join('');
    const parser = new DeckParser({
      name: 'Dedup.html',
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      files: [{ name: 'Dedup.html', contents: html }],
      noLimits: true,
      workspace: new Workspace(true, 'fs'),
    });

    expect(parser.payload[0].cards.map((card) => card.name)).toEqual([
      "<div class='toggle'>First</div>",
      "<div class='toggle'>Twin</div>",
      "<div class='toggle'>Twin</div>",
    ]);
  });
});

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';

import { DeckParser } from '../DeckParser';
import CardOption from '../Settings/CardOption';
import Workspace from '../WorkSpace';
import { ZipHandler } from '../../zip/zip';
import {
  buildHotPathEntries,
  HOT_PATH_PAGE,
  HotPathExportShape,
} from './hotPathExport';
import { unlimitedZipPhotoReads } from '../../../test/fakes/zipPhotoReads';

export interface HotPathOutput {
  deckInfo: unknown;
  media: Record<string, string>;
}

const sha256 = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

function comparableDeckInfo(deckInfo: unknown): unknown {
  if (!Array.isArray(deckInfo)) return deckInfo;
  return deckInfo.map((deck: Record<string, unknown>) => {
    const { id: _randomId, style, ...rest } = deck;
    return { ...rest, styleSha256: sha256(Buffer.from(String(style))) };
  });
}

function readOutput(location: string): HotPathOutput {
  const deckInfo = JSON.parse(
    fs.readFileSync(path.join(location, 'deck_info.json'), 'utf8')
  );
  const media: Record<string, string> = {};
  for (const deck of deckInfo as { cards: { media: string[] }[] }[]) {
    for (const card of deck.cards) {
      for (const name of card.media) {
        media[name] = sha256(fs.readFileSync(path.join(location, name)));
      }
    }
  }
  return { deckInfo: comparableDeckInfo(deckInfo), media };
}

const defaultSettings = () => new CardOption(CardOption.LoadDefaultOptions());

export async function captureSpilledZipBuild(
  shape: HotPathExportShape
): Promise<HotPathOutput> {
  const workspace = new Workspace(true, 'fs');
  const handler = new ZipHandler(
    { anonymous: true },
    unlimitedZipPhotoReads(),
    10
  );
  await handler.build(
    zipSync(buildHotPathEntries(shape), { level: 0 }),
    true,
    defaultSettings(),
    workspace.location
  );
  const parser = new DeckParser({
    name: HOT_PATH_PAGE,
    settings: defaultSettings(),
    files: handler.files,
    noLimits: true,
    workspace,
  });
  await parser.build(workspace);
  return readOutput(workspace.location);
}

export async function captureInMemoryBatchBuild(
  shape: HotPathExportShape
): Promise<HotPathOutput> {
  const entries = buildHotPathEntries(shape);
  const files = Object.entries(entries).map(([name, bytes]) => ({
    name,
    contents: name.endsWith('.html')
      ? Buffer.from(bytes).toString('utf8')
      : Buffer.from(bytes),
  }));
  const workspace = new Workspace(true, 'fs');
  const batchWorkspace = Workspace.subdir(workspace.location);
  const parser = new DeckParser({
    name: HOT_PATH_PAGE,
    settings: defaultSettings(),
    files,
    noLimits: true,
    workspace,
  });
  await parser.writeDeckInfo(batchWorkspace);
  return readOutput(batchWorkspace.location);
}

export async function captureNestedMarkdownBuild(): Promise<HotPathOutput> {
  const markdown = [
    '- First question',
    '    ![a](pics/shared.png)',
    '- Second question',
    '    ![b](pics/shared.png) ![c](pics/other.png)',
    '- Third question',
    '    ![d](pics/missing.png) text',
    '',
  ].join('\n');
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'notes.md',
    settings: new CardOption({
      ...CardOption.LoadDefaultOptions(),
      'markdown-nested-bullet-points': 'true',
    }),
    files: [
      { name: 'notes.md', contents: markdown },
      { name: 'pics/shared.png', contents: Buffer.from('shared-png-bytes') },
      { name: 'pics/other.png', contents: Buffer.from('other-png-bytes') },
    ],
    noLimits: true,
    workspace,
  });
  await parser.build(workspace);
  return readOutput(workspace.location);
}

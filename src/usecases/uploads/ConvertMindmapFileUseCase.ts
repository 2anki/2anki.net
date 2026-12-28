import fs from 'node:fs';

import { parseOpml } from '../../lib/parser/parsers/parseOpml';
import { parseBrainstormsJson } from '../../lib/parser/parsers/parseBrainstormsJson';
import { countMindmapLinks, mindmapToNotes } from '../mindmaps/mindmapToNotes';
import { MindmapData } from '../mindmaps/MindmapData';
import { buildMindmapDeckInfo } from '../mindmaps/buildMindmapDeckInfo';
import CustomExporter from '../../lib/parser/exporters/CustomExporter';
import { isOpmlFile, isBrainstormsJsonFile } from '../../lib/storage/checks';
import getDeckFilename from '../../lib/anki/getDeckFilename';

function parseMindmapFile(filename: string, content: string): MindmapData {
  if (isOpmlFile(filename)) return parseOpml(content);
  if (isBrainstormsJsonFile(filename)) return parseBrainstormsJson(content);
  throw new Error(`Unsupported mindmap file format: ${filename}`);
}

export function describeMindmapCardsLeftOut(count: number): string {
  return count === 1
    ? '1 card left out (mind map too large)'
    : `${count} cards left out (mind map too large)`;
}

export interface MindmapConversionResult {
  cardCount: number;
  cardsLeftOut: number;
  deckName: string;
  apkgPath?: string;
}

export async function convertMindmapFileToApkg(
  filename: string,
  content: Buffer,
  outputDir: string,
  exportAs: { isFree: boolean }
): Promise<MindmapConversionResult> {
  const deckName = filename
    .replace(/\.brainstorms\.json$/i, '')
    .replace(/\.opml$/i, '');

  const data = parseMindmapFile(filename, content.toString('utf-8'));
  const notes = mindmapToNotes(data);

  fs.mkdirSync(outputDir, { recursive: true });
  const deckInfo = buildMindmapDeckInfo(deckName, notes);

  const exporter = new CustomExporter(deckName, outputDir);
  exporter.configure(deckInfo as never, exportAs);
  await exporter.save();

  return {
    cardCount: notes.length,
    cardsLeftOut: countMindmapLinks(data) - notes.length,
    deckName: getDeckFilename(deckName),
    apkgPath: exporter.savedApkgPath ?? undefined,
  };
}

import fs from 'node:fs';
import path from 'node:path';

import { spoolDirectory } from './spool';
import { openDownloads } from './spoolLedger';

export type DeckSelectionFormat = 'zip' | 'merged';

export interface DeckSelectionFile {
  path: string;
  format: DeckSelectionFormat;
  deckCount: number;
  downloadName: string;
}

const SELECTION_FILE_PATTERN =
  /^selection-(\d+)-([0-9a-f-]{36})-(\d+)\.(zip|apkg)$/;
const TOKEN_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isSelectionToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_PATTERN.test(token);
}

function extensionOf(format: DeckSelectionFormat): string {
  return format === 'zip' ? 'zip' : 'apkg';
}

export function selectionDownloadName(
  format: DeckSelectionFormat,
  deckCount: number
): string {
  return `2anki-${deckCount}-decks.${extensionOf(format)}`;
}

export function selectionFilePath(
  owner: string,
  token: string,
  format: DeckSelectionFormat,
  deckCount: number
): string {
  return path.join(
    spoolDirectory(),
    `selection-${owner}-${token}-${deckCount}.${extensionOf(format)}`
  );
}

export async function removeOtherSelectionFiles(
  owner: string,
  keptPath: string
): Promise<void> {
  const names = await fs.promises.readdir(spoolDirectory());
  const kept = path.basename(keptPath);
  const streaming = openDownloads().names;
  await Promise.all(
    names
      .filter((name) => {
        const match = SELECTION_FILE_PATTERN.exec(name);
        return (
          match != null &&
          match[1] === owner &&
          name !== kept &&
          !streaming.has(name)
        );
      })
      .map((name) =>
        fs.promises.rm(path.join(spoolDirectory(), name), { force: true })
      )
  );
}

export async function findSelectionFile(
  owner: string,
  token: string
): Promise<DeckSelectionFile | null> {
  if (!/^\d+$/.test(owner) || !isSelectionToken(token)) {
    return null;
  }
  let names: string[];
  try {
    names = await fs.promises.readdir(spoolDirectory());
  } catch {
    return null;
  }
  for (const name of names) {
    const match = SELECTION_FILE_PATTERN.exec(name);
    if (match == null || match[1] !== owner || match[2] !== token) {
      continue;
    }
    const format: DeckSelectionFormat = match[4] === 'zip' ? 'zip' : 'merged';
    const deckCount = Number(match[3]);
    return {
      path: path.join(spoolDirectory(), name),
      format,
      deckCount,
      downloadName: selectionDownloadName(format, deckCount),
    };
  }
  return null;
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import StorageHandler from '../../lib/storage/StorageHandler';
import UploadRepository, {
  IUploadRepository,
} from '../../data_layer/UploadRespository';
import getDeckFilename from '../../lib/anki/getDeckFilename';
import { BytesToMegaBytes } from '../../lib/misc/file';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import { mindmapToNotes } from './mindmapToNotes';
import { mindmapToClozeNotes } from './mindmapToClozeNotes';
import { mindmapToMarkmapHtml } from './mindmapToMarkmapHtml';
import { collectMindmapImages } from './collectMindmapImages';
import {
  countExcludedMindmapNodes,
  mediaEligibleNodeIds,
} from './mindmapExportCensus';
import { MindmapData } from './MindmapData';
import { buildMindmapDeckInfo } from './buildMindmapDeckInfo';
import CustomExporter from '../../lib/parser/exporters/CustomExporter';
import Note from '../../lib/parser/Note';
import { escapeHtml } from '../../lib/notion-render/escape';
import { MINDMAP_DECK_SOURCE } from '../../lib/upload/storedUploadSource';

export class MindmapNotFoundError extends HttpCodedError {
  constructor() {
    super('Mind map not found', 404, 'not_found');
  }
}

export type MindmapCardType = 'basic' | 'cloze' | 'markmap';

interface ExportInput {
  id: MindmapsId;
  userId: UsersId;
  deckName?: string;
  cardType?: MindmapCardType;
  isPaying: boolean;
}

export interface ExportMindmapResult {
  buffer: Buffer;
  excludedNodeCount: number;
  savedToMyDecks: boolean;
}

export type MyDecksShelf = Pick<IUploadRepository, 'update'>;

const STORED_KEY_MAX_LENGTH = 200;

export class ExportMindmapUseCase {
  constructor(
    private readonly repo: MindmapRepositoryInterface,
    private readonly storage: StorageHandler,
    private readonly myDecks: MyDecksShelf
  ) {}

  private async saveToMyDecks(
    userId: UsersId,
    deckName: string,
    buffer: Buffer,
    cardType: MindmapCardType
  ): Promise<boolean> {
    const key = this.storage.uniqify(
      randomUUID(),
      String(userId),
      STORED_KEY_MAX_LENGTH,
      'apkg'
    );
    try {
      await this.storage.uploadFile(key, buffer);
    } catch {
      console.error('[mindmap] could not store the export for My decks');
      return false;
    }
    try {
      await this.myDecks.update(
        Number(userId),
        getDeckFilename(deckName),
        key,
        BytesToMegaBytes(buffer.byteLength),
        MINDMAP_DECK_SOURCE
      );
    } catch {
      console.error('[mindmap] could not add the export to My decks');
      await this.storage.delete(key);
      return false;
    }
    console.info('[mindmap] export saved to My decks', { cardType });
    return true;
  }

  private buildNotes(
    data: MindmapData,
    deckName: string,
    cardType: MindmapCardType,
    filenameMap: Record<string, string>,
    allMediaFilenames: string[]
  ): Note[] {
    if (cardType === 'markmap') {
      const html = mindmapToMarkmapHtml(data, deckName, filenameMap);
      const note = new Note(escapeHtml(deckName), html);
      note.frontEscaped = true;
      if (allMediaFilenames.length > 0) note.media = allMediaFilenames;
      return [note];
    }
    if (cardType === 'basic') {
      return mindmapToNotes(data, filenameMap);
    }
    return mindmapToClozeNotes(data, filenameMap);
  }

  async execute(input: ExportInput): Promise<ExportMindmapResult> {
    const { id, userId, deckName, cardType = 'basic' } = input;
    const map = await this.repo.findById(id, userId);
    if (map == null) {
      throw new MindmapNotFoundError();
    }

    const resolvedDeckName = deckName ?? map.title;
    const mapData = map.data as MindmapData;
    const excludedNodeCount = countExcludedMindmapNodes(mapData, cardType);
    const collectedImages = await collectMindmapImages(
      mapData,
      this.storage,
      { userId, mapId: map.id },
      mediaEligibleNodeIds(mapData, cardType)
    );

    const filenameMap: Record<string, string> = {};
    const allMediaFilenames: string[] = [];
    for (const img of collectedImages) {
      filenameMap[img.filename] = img.filename;
      allMediaFilenames.push(img.filename);
    }

    const notes = this.buildNotes(
      mapData,
      resolvedDeckName,
      cardType,
      filenameMap,
      allMediaFilenames
    );

    const workspaceDir = path.join(
      os.tmpdir(),
      `mindmap-export-${randomUUID()}`
    );
    fs.mkdirSync(workspaceDir, { recursive: true });

    try {
      const deckInfo = buildMindmapDeckInfo(resolvedDeckName, notes);

      const exporter = new CustomExporter(resolvedDeckName, workspaceDir);
      exporter.configure(deckInfo as never, { isFree: !input.isPaying });

      for (const img of collectedImages) {
        exporter.addMedia(img.filename, img.buffer);
      }

      const buffer = await exporter.save();
      const savedToMyDecks = await this.saveToMyDecks(
        userId,
        resolvedDeckName,
        buffer,
        cardType
      );
      return { buffer, excludedNodeCount, savedToMyDecks };
    } finally {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
  }
}

export function createExportMindmapUseCase(
  database: Knex,
  maps: MindmapRepositoryInterface,
  storage: StorageHandler
): ExportMindmapUseCase {
  return new ExportMindmapUseCase(
    maps,
    storage,
    new UploadRepository(database)
  );
}

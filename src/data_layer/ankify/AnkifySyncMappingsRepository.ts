import { Knex } from 'knex';

import { AnkifySyncMapping, NewAnkifySyncMapping } from '../../entities/ankify';
import { sourceIdChunks } from './sourceIdChunks';

const TABLE = 'ankify_sync_mappings';

const fromRow = (row: AnkifySyncMapping): AnkifySyncMapping => ({
  ...row,
  anki_note_id: Number(row.anki_note_id),
});

export const findBySourceIdsQuery = (
  database: Knex,
  ankifyClientId: number,
  sourceIds: string[]
) =>
  database<AnkifySyncMapping>(TABLE)
    .select('*')
    .where({ ankify_client_id: ankifyClientId })
    .whereIn('source_id', sourceIds);

export interface AnkifySyncMappingsRepositoryInterface {
  findBySourceId(
    ankifyClientId: number,
    sourceId: string
  ): Promise<AnkifySyncMapping | null>;
  findBySourceIds(
    ankifyClientId: number,
    sourceIds: string[]
  ): Promise<AnkifySyncMapping[]>;
  upsert(input: NewAnkifySyncMapping): Promise<AnkifySyncMapping>;
  updateContentHash(
    ankifyClientId: number,
    sourceId: string,
    contentHash: string
  ): Promise<void>;
  listByClient(ankifyClientId: number): Promise<AnkifySyncMapping[]>;
  findByAnkiNoteId(
    ankifyClientId: number,
    ankiNoteId: number
  ): Promise<AnkifySyncMapping | null>;
  deleteByAnkiNoteId(ankifyClientId: number, ankiNoteId: number): Promise<void>;
}

export class AnkifySyncMappingsRepository implements AnkifySyncMappingsRepositoryInterface {
  constructor(private readonly database: Knex) {}

  async findBySourceId(
    ankifyClientId: number,
    sourceId: string
  ): Promise<AnkifySyncMapping | null> {
    const row = await this.database<AnkifySyncMapping>(TABLE)
      .select('*')
      .where({ ankify_client_id: ankifyClientId, source_id: sourceId })
      .first();
    return row == null ? null : fromRow(row);
  }

  async findBySourceIds(
    ankifyClientId: number,
    sourceIds: string[]
  ): Promise<AnkifySyncMapping[]> {
    const found: AnkifySyncMapping[] = [];
    for (const chunk of sourceIdChunks(sourceIds)) {
      const rows = await findBySourceIdsQuery(
        this.database,
        ankifyClientId,
        chunk
      );
      found.push(...rows.map(fromRow));
    }
    return found;
  }

  async upsert(input: NewAnkifySyncMapping): Promise<AnkifySyncMapping> {
    const [row] = await this.database<AnkifySyncMapping>(TABLE)
      .insert({
        ankify_client_id: input.ankify_client_id,
        source_id: input.source_id,
        source_type: input.source_type,
        anki_note_id: input.anki_note_id,
        deck_name: input.deck_name,
        content_hash: input.content_hash ?? null,
        last_synced_at: this.database.fn.now() as unknown as Date,
      })
      .onConflict(['ankify_client_id', 'source_id'])
      .merge({
        anki_note_id: input.anki_note_id,
        deck_name: input.deck_name,
        content_hash: input.content_hash ?? null,
        last_synced_at: this.database.fn.now() as unknown as Date,
      })
      .returning('*');
    return fromRow(row);
  }

  async updateContentHash(
    ankifyClientId: number,
    sourceId: string,
    contentHash: string
  ): Promise<void> {
    await this.database(TABLE)
      .update({ content_hash: contentHash })
      .where({ ankify_client_id: ankifyClientId, source_id: sourceId });
  }

  async listByClient(ankifyClientId: number): Promise<AnkifySyncMapping[]> {
    const rows = await this.database<AnkifySyncMapping>(TABLE)
      .select('*')
      .where({ ankify_client_id: ankifyClientId })
      .orderBy('last_synced_at', 'desc');
    return rows.map(fromRow);
  }

  async findByAnkiNoteId(
    ankifyClientId: number,
    ankiNoteId: number
  ): Promise<AnkifySyncMapping | null> {
    const row = await this.database<AnkifySyncMapping>(TABLE)
      .select('*')
      .where({ ankify_client_id: ankifyClientId, anki_note_id: ankiNoteId })
      .first();
    return row == null ? null : fromRow(row);
  }

  async deleteByAnkiNoteId(
    ankifyClientId: number,
    ankiNoteId: number
  ): Promise<void> {
    await this.database(TABLE)
      .delete()
      .where({ ankify_client_id: ankifyClientId, anki_note_id: ankiNoteId });
  }
}

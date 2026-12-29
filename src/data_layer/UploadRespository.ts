import { Knex } from 'knex';
import {
  type AiFileFailure,
  storableAiFileFailures,
} from '../lib/claude/aiFileFailureReasons';
import Uploads from './public/Uploads';
import { StoredUploadSource } from '../lib/upload/storedUploadSource';

const CONNECTOR_DECK_SOURCE = 'mcp';
const LEGACY_CONNECTOR_DECK_SOURCE = 'app';

export interface LastUpload {
  filename: string;
  created_at: Date;
}

export interface LastReconvertibleUpload {
  key: string;
  filename: string;
  created_at: Date;
}

export interface NativeDeckInsert {
  owner: number;
  key: string;
  filename: string;
  size_mb: number;
  dedupe_key: string | null;
}

export interface ConvertedDeckInsert {
  owner: number;
  object_id: string;
  key: string;
  filename: string;
  size_mb: number;
}

export interface UploadConversionMeta {
  droppedImageCount?: number;
  imageDropReason?: string | null;
  emptyBackCount?: number;
  cardsHeldBack?: number;
  skippedAiFiles?: AiFileFailure[];
}

function skippedAiFilesColumn(
  failures: AiFileFailure[] | undefined
): string | null {
  const storable = storableAiFileFailures(failures ?? []);
  return storable.length === 0 ? null : JSON.stringify(storable);
}

export interface IUploadRepository {
  deleteUpload(owner: number, key: string): Promise<number>;
  getUploadsByOwner(owner: number): Promise<Uploads[]>;
  findByIdAndOwner(id: number, owner: number): Promise<Uploads | null>;
  findConnectorDeckByObjectId(objectId: string): Promise<Uploads | null>;
  findByKey(owner: number, key: string): Promise<Uploads | null>;
  findAllByObjectIdAndOwner(
    objectId: string,
    owner: number
  ): Promise<Uploads[]>;
  update(
    owner: number,
    filename: string,
    key: string,
    size_mb: number,
    source?: StoredUploadSource | null,
    conversionMeta?: UploadConversionMeta
  ): Promise<Uploads[]>;
  getLastUploadForUser(userId: number): Promise<LastUpload | null>;
  getLastReconvertibleUpload(
    userId: number
  ): Promise<LastReconvertibleUpload | null>;
  findByOwnerAndDedupeKey(
    owner: number,
    dedupeKey: string
  ): Promise<Uploads | null>;
  insertNativeDeck(row: NativeDeckInsert): Promise<Uploads>;
  insertConvertedDeck(row: ConvertedDeckInsert): Promise<Uploads>;
  insertNotionDeck(row: ConvertedDeckInsert): Promise<void>;
}
class UploadRepository implements IUploadRepository {
  private readonly table = 'uploads';

  constructor(private readonly database: Knex) {}

  deleteUpload(owner: number, key: string): Promise<number> {
    if (owner == null) {
      console.warn('[UploadRepository] deleteUpload called with no owner');
      return Promise.resolve(0);
    }
    return this.database(this.table).del().where({ owner, key });
  }

  async getAllUploadReferences(): Promise<
    { id: number; key: string; owner: number }[]
  > {
    const rows = await this.database<Uploads>(this.table)
      .select('id', 'key', 'owner')
      .whereNotNull('key');
    return rows
      .filter((row) => typeof row.key === 'string' && row.key.length > 0)
      .map((row) => ({ id: row.id, key: row.key, owner: row.owner }));
  }

  getUploadsByOwner(owner: number): Promise<Uploads[]> {
    if (owner == null) {
      console.warn('[UploadRepository] getUploadsByOwner called with no owner');
      return Promise.resolve([]);
    }
    return this.database(this.table)
      .where({ owner: owner })
      .orderBy('id', 'desc')
      .returning('*');
  }

  async findByIdAndOwner(id: number, owner: number): Promise<Uploads | null> {
    if (owner == null || id == null) {
      return null;
    }
    const row = await this.database<Uploads>(this.table)
      .select('*')
      .where('id', id)
      .andWhere('owner', owner)
      .first();
    return row ?? null;
  }

  async findConnectorDeckByObjectId(objectId: string): Promise<Uploads | null> {
    if (objectId == null) {
      return null;
    }
    const row = await this.database<Uploads>(this.table)
      .select('*')
      .where({ object_id: objectId })
      .whereIn('source', [CONNECTOR_DECK_SOURCE, LEGACY_CONNECTOR_DECK_SOURCE])
      .whereNotNull('key')
      .first();
    return row ?? null;
  }

  async findByKey(owner: number, key: string): Promise<Uploads | null> {
    if (owner == null || key == null) {
      return null;
    }
    const row = await this.database<Uploads>(this.table)
      .select('*')
      .where({ owner, key })
      .first();
    return row ?? null;
  }

  async findAllByObjectIdAndOwner(
    objectId: string,
    owner: number
  ): Promise<Uploads[]> {
    if (owner == null || objectId == null) {
      return [];
    }
    return this.database<Uploads>(this.table)
      .select('*')
      .where({ owner, object_id: objectId });
  }

  update(
    owner: number,
    filename: string,
    key: string,
    size_mb: number,
    source: StoredUploadSource | null = null,
    conversionMeta?: UploadConversionMeta
  ): Promise<Uploads[]> {
    return this.database(this.table).insert({
      owner,
      filename,
      key,
      size_mb,
      source,
      dropped_image_count: conversionMeta?.droppedImageCount ?? null,
      image_drop_reason: conversionMeta?.imageDropReason ?? null,
      empty_back_count: conversionMeta?.emptyBackCount ?? null,
      cards_held_back: conversionMeta?.cardsHeldBack ?? null,
      skipped_ai_files: skippedAiFilesColumn(conversionMeta?.skippedAiFiles),
    });
  }

  async getLastUploadForUser(userId: number): Promise<LastUpload | null> {
    const row = await this.database<Uploads>(this.table)
      .select('filename', 'created_at')
      .where({ owner: userId })
      .whereNotNull('filename')
      .orderBy('created_at', 'desc')
      .first();
    if (row == null || row.filename == null || row.created_at == null) {
      return null;
    }
    return { filename: row.filename, created_at: row.created_at };
  }

  async getLastReconvertibleUpload(
    userId: number
  ): Promise<LastReconvertibleUpload | null> {
    if (userId == null) {
      return null;
    }
    const row = await this.database<Uploads>(this.table)
      .select('key', 'filename', 'created_at')
      .where({ owner: userId })
      .whereNotNull('filename')
      .whereRaw('lower(key) like ?', ['%.apkg'])
      .orderBy('created_at', 'desc')
      .first();
    if (row == null || row.filename == null || row.created_at == null) {
      return null;
    }
    return {
      key: row.key,
      filename: row.filename,
      created_at: row.created_at,
    };
  }

  async findByOwnerAndDedupeKey(
    owner: number,
    dedupeKey: string
  ): Promise<Uploads | null> {
    if (owner == null || dedupeKey == null) {
      return null;
    }
    const row = await this.database<Uploads>(this.table)
      .select('*')
      .where({ owner, dedupe_key: dedupeKey })
      .first();
    return row ?? null;
  }

  async insertNativeDeck(row: NativeDeckInsert): Promise<Uploads> {
    const [inserted] = await this.database<Uploads>(this.table)
      .insert({
        owner: row.owner,
        key: row.key,
        filename: row.filename,
        size_mb: row.size_mb,
        object_id: null,
        source: 'app',
        dedupe_key: row.dedupe_key,
      })
      .returning('*');
    return inserted;
  }

  async insertConvertedDeck(row: ConvertedDeckInsert): Promise<Uploads> {
    const [inserted] = await this.database<Uploads>(this.table)
      .insert({
        owner: row.owner,
        object_id: row.object_id,
        key: row.key,
        filename: row.filename,
        size_mb: row.size_mb,
        source: CONNECTOR_DECK_SOURCE,
      })
      .returning('*');
    return inserted;
  }

  async insertNotionDeck(row: ConvertedDeckInsert): Promise<void> {
    await this.database<Uploads>(this.table).insert({
      owner: row.owner,
      object_id: row.object_id,
      key: row.key,
      filename: row.filename,
      size_mb: row.size_mb,
    });
  }
}

export default UploadRepository;

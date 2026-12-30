import { Knex } from 'knex';

export interface OwnedFile {
  key: string;
  filename: string | null;
}

class DownloadRepository {
  table: string;

  constructor(private database: Knex) {
    this.table = 'uploads';
  }

  getFile(owner: string, key: string) {
    if (owner == null) {
      console.warn('[DownloadRepository] getFile called with no owner');
      return Promise.resolve(undefined);
    }
    const query = { key, owner };
    return this.database(this.table).where(query).returning(['key']).first();
  }

  findOwnedFilesQuery(owner: string, keys: string[]) {
    return this.database(this.table)
      .where({ owner })
      .whereIn('key', keys)
      .select('key', 'filename');
  }

  async findOwnedFiles(owner: string, keys: string[]): Promise<OwnedFile[]> {
    if (owner == null || keys.length === 0) {
      return [];
    }
    const rows: Array<{ key: string; filename: string | null }> =
      await this.findOwnedFilesQuery(owner, keys);
    return rows.map((row) => ({ key: row.key, filename: row.filename }));
  }

  async getFilename(owner: string, key: string): Promise<string | null> {
    if (owner == null) {
      return null;
    }
    const row = await this.database(this.table)
      .where({ key, owner })
      .select('filename')
      .first();
    return row?.filename ?? null;
  }
}

export default DownloadRepository;

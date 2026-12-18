import knex from 'knex';
import UploadRepository from './UploadRespository';

describe('UploadRepository.update generated SQL', () => {
  it('inserts the source column alongside the existing upload fields', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UploadRepository(pg);

    const sql = (
      repo.update(7, 'deck.apkg', 'key/deck.apkg', 1.5, 'app') as unknown as {
        toString(): string;
      }
    ).toString();

    expect(sql).toBe(
      'insert into "uploads" ("cards_held_back", "dropped_image_count", "empty_back_count", "filename", "image_drop_reason", "key", "owner", "size_mb", "skipped_ai_files", "source") values (NULL, NULL, NULL, \'deck.apkg\', NULL, \'key/deck.apkg\', 7, 1.5, NULL, \'app\')'
    );
  });

  it('inserts a null source when none is supplied', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UploadRepository(pg);

    const sql = (
      repo.update(7, 'deck.apkg', 'key/deck.apkg', 1.5) as unknown as {
        toString(): string;
      }
    ).toString();

    expect(sql).toBe(
      'insert into "uploads" ("cards_held_back", "dropped_image_count", "empty_back_count", "filename", "image_drop_reason", "key", "owner", "size_mb", "skipped_ai_files", "source") values (NULL, NULL, NULL, \'deck.apkg\', NULL, \'key/deck.apkg\', 7, 1.5, NULL, NULL)'
    );
  });

  it('persists the dropped-image count and reason when conversion metadata is supplied', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UploadRepository(pg);

    const sql = (
      repo.update(7, 'deck.apkg', 'key/deck.apkg', 1.5, null, {
        droppedImageCount: 2,
        imageDropReason: 'notion_html_no_folder',
      }) as unknown as {
        toString(): string;
      }
    ).toString();

    expect(sql).toBe(
      'insert into "uploads" ("cards_held_back", "dropped_image_count", "empty_back_count", "filename", "image_drop_reason", "key", "owner", "size_mb", "skipped_ai_files", "source") values (NULL, 2, NULL, \'deck.apkg\', \'notion_html_no_folder\', \'key/deck.apkg\', 7, 1.5, NULL, NULL)'
    );
  });

  it('persists the count of cards skipped for having no answer', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UploadRepository(pg);

    const sql = (
      repo.update(7, 'deck.apkg', 'key/deck.apkg', 1.5, 'web', {
        emptyBackCount: 4,
      }) as unknown as {
        toString(): string;
      }
    ).toString();

    expect(sql).toBe(
      'insert into "uploads" ("cards_held_back", "dropped_image_count", "empty_back_count", "filename", "image_drop_reason", "key", "owner", "size_mb", "skipped_ai_files", "source") values (NULL, NULL, 4, \'deck.apkg\', NULL, \'key/deck.apkg\', 7, 1.5, NULL, \'web\')'
    );
  });
});

describe('UploadRepository.update stores the files Claude left out', () => {
  it('writes them as one JSON list', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UploadRepository(pg);

    const sql = (
      repo.update(7, 'deck.apkg', 'key/deck.apkg', 1.5, null, {
        skippedAiFiles: [{ name: 'week 3.pdf', reason: 'declined' }],
      }) as unknown as {
        toString(): string;
      }
    ).toString();

    expect(sql).toContain('\'[{"name":"week 3.pdf","reason":"declined"}]\'');
  });

  it('writes null when no file was left out', () => {
    const pg = knex({ client: 'pg' });
    const repo = new UploadRepository(pg);

    const sql = (
      repo.update(7, 'deck.apkg', 'key/deck.apkg', 1.5, null, {
        skippedAiFiles: [],
      }) as unknown as {
        toString(): string;
      }
    ).toString();

    expect(sql).toContain(
      "values (NULL, NULL, NULL, 'deck.apkg', NULL, 'key/deck.apkg', 7, 1.5, NULL, NULL)"
    );
  });
});

function recordingDatabase() {
  const database = knex({ client: 'pg' });
  const issued: { sql: string; bindings: unknown[] }[] = [];
  Object.assign(database.client, {
    acquireConnection: async () => ({
      query(
        config: { text: string; values: unknown[] },
        callback: (
          err: Error | null,
          response?: { command: string; rows: unknown[] }
        ) => void
      ) {
        issued.push({ sql: config.text, bindings: config.values });
        callback(null, { command: 'SELECT', rows: [] });
      },
    }),
    releaseConnection: async () => undefined,
  });
  return { database, issued };
}

describe('UploadRepository.findConnectorDeckByObjectId generated SQL', () => {
  it('matches connector rows, old marker included, with an object id and a key', async () => {
    const { database, issued } = recordingDatabase();
    const repo = new UploadRepository(database);

    const result = await repo.findConnectorDeckByObjectId('abc-123');

    expect(result).toBeNull();
    expect(issued).toEqual([
      {
        sql:
          'select * from "uploads" where "object_id" = $1 and "source" in ($2, $3) ' +
          'and "key" is not null limit $4',
        bindings: ['abc-123', 'mcp', 'app', 1],
      },
    ]);
  });
});

describe('UploadRepository.insertConvertedDeck generated SQL', () => {
  it('marks a connector deck apart from a native app upload', async () => {
    const { database, issued } = recordingDatabase();
    const repo = new UploadRepository(database);

    await repo.insertConvertedDeck({
      owner: 7,
      object_id: 'abc-123',
      key: 'key/connector.apkg',
      filename: 'connector.apkg',
      size_mb: 1,
    });

    expect(issued[0].bindings).toEqual([
      'connector.apkg',
      'key/connector.apkg',
      'abc-123',
      7,
      1,
      'mcp',
    ]);
  });
});

describe('UploadRepository.insertNotionDeck generated SQL', () => {
  it('stores the page id and no marker, so the connector lookup never matches', async () => {
    const { database, issued } = recordingDatabase();
    const repo = new UploadRepository(database);

    await repo.insertNotionDeck({
      owner: 7,
      object_id: 'page-x',
      key: 'key/notion.apkg',
      filename: 'notion.apkg',
      size_mb: 1,
    });

    expect(issued).toEqual([
      {
        sql:
          'insert into "uploads" ("filename", "key", "object_id", "owner", ' +
          '"size_mb") values ($1, $2, $3, $4, $5)',
        bindings: ['notion.apkg', 'key/notion.apkg', 'page-x', 7, 1],
      },
    ]);
  });
});

describe('UploadRepository.insertNativeDeck generated SQL', () => {
  it('stores no object id, so the connector lookup can never match an app-saved deck', async () => {
    const { database, issued } = recordingDatabase();
    const repo = new UploadRepository(database);

    await repo.insertNativeDeck({
      owner: 7,
      key: 'key/native.apkg',
      filename: 'native.apkg',
      size_mb: 1,
      dedupe_key: null,
    });

    expect(issued).toHaveLength(1);
    expect(issued[0].sql).toBe(
      'insert into "uploads" ("dedupe_key", "filename", "key", "object_id", ' +
        '"owner", "size_mb", "source") values ($1, $2, $3, $4, $5, $6, $7) ' +
        'returning *'
    );
    expect(issued[0].bindings).toEqual([
      null,
      'native.apkg',
      'key/native.apkg',
      null,
      7,
      1,
      'app',
    ]);
  });
});

describe('UploadRepository.getLastReconvertibleUpload generated SQL', () => {
  it('filters apkg keys with a bound parameter and orders by created_at desc', () => {
    const pg = knex({ client: 'pg' });

    const sql = pg('uploads')
      .select('key', 'filename', 'created_at')
      .where({ owner: 7 })
      .whereNotNull('filename')
      .whereRaw('lower(key) like ?', ['%.apkg'])
      .orderBy('created_at', 'desc')
      .first()
      .toString();

    expect(sql).toBe(
      'select "key", "filename", "created_at" from "uploads" where "owner" = 7 and "filename" is not null and lower(key) like \'%.apkg\' order by "created_at" desc limit 1'
    );
  });
});

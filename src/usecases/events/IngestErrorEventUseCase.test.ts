import {
  ErrorEventInsert,
  IErrorEventRepository,
} from '../../data_layer/ErrorEventRepository';
import {
  IngestErrorEventUseCase,
  MAX_STORED_TEXT_LENGTH,
} from './IngestErrorEventUseCase';

function makeRepository(): IErrorEventRepository & {
  inserts: ErrorEventInsert[];
} {
  const inserts: ErrorEventInsert[] = [];
  return {
    inserts,
    async insert(row: ErrorEventInsert) {
      inserts.push(row);
    },
    async existsWithinWindow() {
      return false;
    },
    async listGroups() {
      return [];
    },
    async countGroups() {
      return 0;
    },
    async latestSamples() {
      return [];
    },
    async resolveGroup() {},
    async reopenGroup() {},
  };
}

function ingest(repository: IErrorEventRepository, url: string | null) {
  return new IngestErrorEventUseCase(repository).execute({
    source: 'web',
    payload: { message: 'Something broke', url },
    ipHash: 'ip-hash',
  });
}

function ingestPayload(
  repository: IErrorEventRepository,
  payload: { message: string; stack?: string | null; url?: string | null }
) {
  return new IngestErrorEventUseCase(repository).execute({
    source: 'web',
    payload,
    ipHash: 'ip-hash',
  });
}

describe('IngestErrorEventUseCase', () => {
  it.each([
    [
      'a returning pass buyer',
      'https://2anki.net/upload?pass_session=cs_live_a1B2c3D4e5F6g7',
      'https://2anki.net/upload',
    ],
    [
      'a returning plan buyer',
      'https://2anki.net/upload?checkout=success&session_id=cs_test_a1B2c3D4e5F6g7',
      'https://2anki.net/upload',
    ],
    [
      'someone resetting a password',
      'https://2anki.net/users/r/abcdef12',
      'https://2anki.net/users/r/:id',
    ],
    [
      'someone opening a shared deck',
      'https://2anki.net/s/9f8e7d6c',
      'https://2anki.net/s/:id',
    ],
    [
      'someone signing in by link',
      'https://2anki.net/auth/magic?token=abcDEF123456#done',
      'https://2anki.net/auth/magic',
    ],
  ])(
    'stores the page of %s without ids, query or fragment',
    async (_who, url, stored) => {
      const repository = makeRepository();

      await ingest(repository, url);

      expect(repository.inserts[0].url).toBe(stored);
    }
  );

  it('stores a page without ids as its origin and path', async () => {
    const repository = makeRepository();

    await ingest(repository, 'https://2anki.net/upload?ref=mcp');

    expect(repository.inserts[0].url).toBe('https://2anki.net/upload');
  });

  it('stores no page when the report has none', async () => {
    const repository = makeRepository();

    await ingest(repository, null);

    expect(repository.inserts[0].url).toBeNull();
  });

  it('stores no page when the address cannot be read', async () => {
    const repository = makeRepository();

    await ingest(repository, 'not a url');

    expect(repository.inserts[0].url).toBeNull();
  });

  it('drops a token from an address inside the message and the stack', async () => {
    const repository = makeRepository();

    await ingestPayload(repository, {
      message: 'Network error on https://2anki.net/users/r/abcdef12?t=s3cr3t',
      stack:
        'Error: failed\n    at load (https://2anki.net/assets/index-AbC12.js:3:4)\n    from https://2anki.net/s/9f8e7d6c?x=1',
    });

    expect(repository.inserts[0]).toMatchObject({
      message: 'Network error on https://2anki.net/users/r/:id',
      stack:
        'Error: failed\n    at load (https://2anki.net/assets/index-AbC12.js:3:4)\n    from https://2anki.net/s/:id',
    });
    expect(JSON.stringify(repository.inserts[0])).not.toContain('s3cr3t');
  });

  it('cuts a long message and stack to the stored length before storing', async () => {
    const repository = makeRepository();
    const long = 'x'.repeat(MAX_STORED_TEXT_LENGTH + 500);

    await ingestPayload(repository, { message: long, stack: long });

    expect(repository.inserts[0].message).toHaveLength(MAX_STORED_TEXT_LENGTH);
    expect(repository.inserts[0].stack).toHaveLength(MAX_STORED_TEXT_LENGTH);
  });

  it('keeps a message as long as the largest report the endpoint accepts', () => {
    expect(MAX_STORED_TEXT_LENGTH).toBeGreaterThanOrEqual(10 * 1024);
  });

  it('drops a token from an address inside the context', async () => {
    const repository = makeRepository();

    await new IngestErrorEventUseCase(repository).execute({
      source: 'web',
      payload: {
        message: 'Chunk load failed',
        context: {
          originalMessage: 'https://2anki.net/auth/magic?token=s3cr3t',
          nested: { frames: ['at /users/r/s3cr3t?x=1'] },
          attempt: 2,
          recovered: false,
        },
      },
      ipHash: 'ip-hash',
    });

    expect(repository.inserts[0].context).toEqual({
      originalMessage: 'https://2anki.net/auth/magic',
      nested: { frames: ['at /users/r/:id'] },
      attempt: 2,
      recovered: false,
    });
    expect(JSON.stringify(repository.inserts[0].context)).not.toContain(
      's3cr3t'
    );
  });

  it('drops context values nested deeper than the redaction walks', async () => {
    const repository = makeRepository();
    let deep: Record<string, unknown> = {
      leak: 'https://2anki.net/auth/magic?token=s3cr3t',
    };
    for (let level = 0; level < 20; level += 1) {
      deep = { inner: deep };
    }

    await new IngestErrorEventUseCase(repository).execute({
      source: 'web',
      payload: { message: 'Deep context', context: deep },
      ipHash: 'ip-hash',
    });

    expect(JSON.stringify(repository.inserts[0].context)).not.toContain(
      's3cr3t'
    );
  });

  it('groups the same failure on two token pages together', async () => {
    const repository = makeRepository();

    await ingestPayload(repository, {
      message: 'Failed on https://2anki.net/users/r/abcdef12',
    });
    await ingestPayload(repository, {
      message: 'Failed on https://2anki.net/users/r/zyxwvu98',
    });

    expect(repository.inserts[0].message_hash).toBe(
      repository.inserts[1].message_hash
    );
  });
});

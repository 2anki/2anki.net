import { errorWithoutObjectIds } from './errorWithoutObjectIds';

const WORKSPACE_ID = '3f2b8c1e-9d4a-4e6f-8b7c-1a2d3e4f5a6b';
const NOTION_PAGE_ID = '0123456789abcdef0123456789abcdef';

function errorWith(message: string, code?: string | number): Error {
  const error = new Error(message);
  return code == null ? error : Object.assign(error, { code });
}

describe('errorWithoutObjectIds', () => {
  it('strips a workspace id from a file path in the message', () => {
    const error = errorWith(
      `ENOENT: no such file or directory, open '/tmp/workspaces/${WORKSPACE_ID}/deck.apkg'`,
      'ENOENT'
    );

    expect(errorWithoutObjectIds(error).message).toBe(
      "ENOENT: no such file or directory, open '/tmp/workspaces/<redacted>/deck.apkg'"
    );
  });

  it('strips a workspace id written in capitals', () => {
    const error = errorWith(`rmdir /tmp/${WORKSPACE_ID.toUpperCase()}`);

    expect(errorWithoutObjectIds(error).message).toBe('rmdir /tmp/<redacted>');
  });

  it('strips a workspace id from a Windows path', () => {
    const error = errorWith(`open C:\\ws\\${WORKSPACE_ID}\\deck.apkg`);

    expect(errorWithoutObjectIds(error).message).toBe(
      'open C:\\ws\\<redacted>\\deck.apkg'
    );
  });

  it('strips a Notion page id written without dashes', () => {
    const error = errorWith(`Could not find block with ID: ${NOTION_PAGE_ID}.`);

    expect(errorWithoutObjectIds(error).message).toBe(
      'Could not find block with ID: <redacted>.'
    );
  });

  it('strips the token of a download path', () => {
    const error = errorWith('GET /download/aB3dE5fG7hJ9kL1m/bulk returned 404');

    expect(errorWithoutObjectIds(error).message).toBe(
      'GET /download/<redacted>/bulk returned 404'
    );
  });

  it('strips the token of a download path with a doubled slash', () => {
    const error = errorWith('GET //download//aB3dE5fG7hJ9kL1m returned 404');

    expect(errorWithoutObjectIds(error).message).not.toContain(
      'aB3dE5fG7hJ9kL1m'
    );
  });

  it('strips a workspace id from the stack', () => {
    const error = errorWith(`open '/tmp/workspaces/${WORKSPACE_ID}/a.html'`);

    const logged = errorWithoutObjectIds(error);

    expect(logged.stack).toContain('/tmp/workspaces/<redacted>/a.html');
    expect(logged.stack).not.toContain(WORKSPACE_ID);
  });

  it('keeps the error class and a string code', () => {
    class StorageError extends Error {
      name = 'StorageError';
    }
    const error = Object.assign(new StorageError(`key ${WORKSPACE_ID}`), {
      code: 'EACCES',
    });

    expect(errorWithoutObjectIds(error)).toMatchObject({
      name: 'StorageError',
      code: 'EACCES',
      message: 'key <redacted>',
    });
  });

  it('keeps a numeric code', () => {
    expect(errorWithoutObjectIds(errorWith('exit', 1))).toMatchObject({
      name: 'Error',
      code: 1,
      message: 'exit',
    });
  });

  it('leaves out a code that is not a string or a number', () => {
    const error = Object.assign(new Error('odd'), { code: { nested: true } });

    expect(errorWithoutObjectIds(error)).not.toHaveProperty('code');
  });

  it('leaves a message with no ids as it is', () => {
    expect(errorWithoutObjectIds(errorWith('No decks created')).message).toBe(
      'No decks created'
    );
  });

  it('keeps a hex run longer than an id', () => {
    const sha = 'a'.repeat(40);

    expect(errorWithoutObjectIds(errorWith(`at ${sha}`)).message).toBe(
      `at ${sha}`
    );
  });

  it('strips a workspace id from a thrown string', () => {
    expect(errorWithoutObjectIds(`failed in /tmp/${WORKSPACE_ID}`)).toEqual({
      name: 'Error',
      message: 'failed in /tmp/<redacted>',
    });
  });
});

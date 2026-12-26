import type { Knex } from 'knex';
import { vi, type Mock } from 'vitest';

import { UserDeletionService } from './UserDeletionService';
import NotionRepository from '../data_layer/NotionRespository';
import instrumentedAxios from './observability/instrumentedAxios';
import {
  connectNotion,
  createNotionConnectionsDatabase,
} from '../test/notionConnectionsDatabase';

vi.mock('./observability/instrumentedAxios', () => ({
  default: { post: vi.fn() },
}));

const ALICE = 7;
const BOB = 8;
const CLIENT_ID = 'client-abc';
const CLIENT_CREDENTIAL = 'integration-credential';
const NOTION_REVOKE_URL = 'https://api.notion.com/v1/oauth/revoke';
const post = instrumentedAxios.post as Mock;

let database: Knex;
let repository: NotionRepository;

const connect = (owner: number, accessToken: string, botId: string) =>
  connectNotion(repository, owner, accessToken, botId);

const accountRows = {
  deleteUser: vi.fn(async (owner: string) =>
    database('notion_tokens')
      .where({ owner: Number(owner) })
      .del()
  ),
};

const service = () =>
  new UserDeletionService(
    accountRows,
    { deleteByPrefix: vi.fn().mockResolvedValue(0) },
    repository
  );

const revokeCalls = () =>
  post.mock.calls.filter(([, url]) => url === NOTION_REVOKE_URL);

beforeEach(async () => {
  vi.stubEnv('NOTION_CLIENT_ID', CLIENT_ID);
  vi.stubEnv('NOTION_CLIENT_SECRET', CLIENT_CREDENTIAL);
  vi.stubEnv('THE_HASHING_SECRET', 'test-hashing-secret');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  post.mockReset();
  post.mockResolvedValue({ status: 200, data: {} });
  accountRows.deleteUser.mockClear();
  database = await createNotionConnectionsDatabase();
  repository = new NotionRepository(database);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.destroy();
});

describe('deleting an account that connected Notion', () => {
  it('revokes the Notion token upstream once the account is gone', async () => {
    await connect(ALICE, 'notion-grant-alice', 'bot-alice');

    await service().deleteUser(String(ALICE));

    expect(accountRows.deleteUser).toHaveBeenCalledWith(String(ALICE));
    expect(revokeCalls()).toEqual([
      [
        'notion',
        NOTION_REVOKE_URL,
        { token: 'notion-grant-alice' },
        expect.objectContaining({
          auth: { username: CLIENT_ID, password: CLIENT_CREDENTIAL },
        }),
      ],
    ]);
  });

  it('keeps the token when another account holds the same Notion connection', async () => {
    await connect(ALICE, 'notion-grant-shared', 'bot-shared');
    await connect(BOB, 'notion-grant-shared', 'bot-shared');

    await service().deleteUser(String(BOB));

    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(ALICE))).toBe(
      'notion-grant-shared'
    );
  });

  it('still deletes the account when Notion refuses the revoke', async () => {
    await connect(ALICE, 'notion-grant-alice', 'bot-alice');
    post.mockRejectedValue(new Error('Request failed with status code 503'));

    await expect(service().deleteUser(String(ALICE))).resolves.toBe(1);

    expect(await repository.getNotionToken(String(ALICE))).toBeNull();
  });

  it('does not revoke when the account deletion itself fails', async () => {
    await connect(ALICE, 'notion-grant-alice', 'bot-alice');
    accountRows.deleteUser.mockRejectedValueOnce(new Error('db down'));

    await expect(service().deleteUser(String(ALICE))).rejects.toThrow(
      'db down'
    );

    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(ALICE))).toBe(
      'notion-grant-alice'
    );
  });
});

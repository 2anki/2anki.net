import type { Knex } from 'knex';
import { vi, type Mock } from 'vitest';

import UsersService from './UsersService';
import type UsersRepository from '../data_layer/UsersRepository';
import NotionRepository from '../data_layer/NotionRespository';
import instrumentedAxios from './observability/instrumentedAxios';
import type { IEmailService } from './EmailService/EmailService';
import {
  connectNotion,
  createNotionConnectionsDatabase,
  sealNotionGrant,
  storePendingNativeGrant,
} from '../test/notionConnectionsDatabase';

vi.mock('./observability/instrumentedAxios', () => ({
  default: { post: vi.fn() },
}));
vi.mock('../lib/storage/StorageHandler', () => ({
  default: class {
    deleteByPrefix = vi.fn().mockResolvedValue(0);
  },
}));

const ALICE = 7;
const BOB = 8;
const NOTION_REVOKE_URL = 'https://api.notion.com/v1/oauth/revoke';
const post = instrumentedAxios.post as Mock;

let database: Knex;

const usersService = () =>
  new UsersService(
    {
      deleteUser: async (owner: string) =>
        database('notion_tokens')
          .where({ owner: Number(owner) })
          .del(),
    } as unknown as UsersRepository,
    {} as IEmailService
  );

const revokedTokens = () =>
  post.mock.calls
    .filter(([, url]) => url === NOTION_REVOKE_URL)
    .map(([, , body]) => body);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
  vi.stubEnv('NOTION_CLIENT_ID', 'client-abc');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'integration-credential');
  vi.stubEnv('THE_HASHING_SECRET', 'test-hashing-secret');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  post.mockReset();
  post.mockResolvedValue({ status: 200, data: {} });
  database = await createNotionConnectionsDatabase();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.destroy();
});

describe('UsersService.deleteUser and the Notion connection', () => {
  it('reads and revokes the grant through the Notion repository it is given', async () => {
    const notionConnections = new NotionRepository(database);
    await connectNotion(
      notionConnections,
      ALICE,
      'notion-grant-alice',
      'bot-a'
    );

    await usersService().deleteUser(String(ALICE), notionConnections);

    expect(revokedTokens()).toEqual([{ token: 'notion-grant-alice' }]);
    expect(await notionConnections.getNotionToken(String(ALICE))).toBeNull();
  });

  it("does not revoke a grant another account's app connect is about to store", async () => {
    const notionConnections = new NotionRepository(database);
    await connectNotion(notionConnections, BOB, 'notion-grant-shared', 'bot-s');
    await storePendingNativeGrant(
      database,
      ALICE,
      sealNotionGrant('notion-grant-shared', 'bot-s'),
      new Date('2026-12-26T12:10:00Z')
    );

    await usersService().deleteUser(String(BOB), notionConnections);

    expect(revokedTokens()).toEqual([]);
    expect(await notionConnections.getNotionToken(String(BOB))).toBeNull();
  });
});

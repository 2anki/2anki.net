import type { Knex } from 'knex';
import { vi, type Mock } from 'vitest';
import type { Request, Response } from 'express';

import NotionController from './NotionController';
import { NotionService } from '../services/NotionService/NotionService';
import NotionRepository from '../data_layer/NotionRespository';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import {
  connectNotion,
  createNotionConnectionsDatabase,
} from '../test/notionConnectionsDatabase';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('../services/observability/instrumentedAxios', () => ({
  default: { post: vi.fn() },
}));

const ALICE = 7;
const BOB = 8;
const CLIENT_ID = 'client-abc';
const CLIENT_CREDENTIAL = 'integration-credential';
const NOTION_REVOKE_URL = 'https://api.notion.com/v1/oauth/revoke';
const post = instrumentedAxios.post as Mock;

type FakeRes = Response & { status: Mock; send: Mock };

function fakeRes(owner: number): FakeRes {
  const res = { locals: { owner }, status: vi.fn(), send: vi.fn() };
  res.status.mockReturnValue(res);
  res.send.mockReturnValue(res);
  return res as unknown as FakeRes;
}

let database: Knex;
let repository: NotionRepository;
let controller: NotionController;

const connect = (owner: number, accessToken: string, botId: string | null) =>
  connectNotion(repository, owner, accessToken, botId);

async function disconnect(owner: number) {
  const res = fakeRes(owner);
  await controller.disconnect({} as Request, res);
  return res;
}

const revokeCalls = () =>
  post.mock.calls.filter(([, url]) => url === NOTION_REVOKE_URL);

const loggedText = () =>
  [console.info, console.warn, console.error]
    .flatMap((spy) => (spy as Mock).mock.calls)
    .map((args) => JSON.stringify(args))
    .join('\n');

beforeEach(async () => {
  vi.stubEnv('NOTION_CLIENT_ID', CLIENT_ID);
  vi.stubEnv('NOTION_CLIENT_SECRET', CLIENT_CREDENTIAL);
  vi.stubEnv('THE_HASHING_SECRET', 'test-hashing-secret');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  post.mockReset();
  post.mockResolvedValue({ status: 200, data: {} });

  database = await createNotionConnectionsDatabase();
  repository = new NotionRepository(database);
  controller = new NotionController(new NotionService(repository), repository);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.destroy();
});

describe('disconnecting Notion', () => {
  it('revokes the stored token at Notion with the integration credentials', async () => {
    await connect(ALICE, 'notion-grant-alice', 'bot-alice');

    const res = await disconnect(ALICE);

    expect(res.status).toHaveBeenCalledWith(200);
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
    expect(await repository.getNotionToken(String(ALICE))).toBeNull();
  });

  it('keeps a token another account holds for the same Notion connection', async () => {
    await connect(ALICE, 'notion-grant-shared', 'bot-shared');
    await connect(BOB, 'notion-grant-shared', 'bot-shared');

    const res = await disconnect(BOB);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(BOB))).toBeNull();
    expect(await repository.getNotionToken(String(ALICE))).toBe(
      'notion-grant-shared'
    );
  });

  it('leaves other connected accounts able to read their token', async () => {
    await connect(ALICE, 'notion-grant-alice', 'bot-alice');
    await connect(BOB, 'notion-grant-bob', 'bot-bob');

    await disconnect(BOB);

    expect(await repository.getNotionToken(String(ALICE))).toBe(
      'notion-grant-alice'
    );
    expect(revokeCalls().map(([, , body]) => body)).toEqual([
      { token: 'notion-grant-bob' },
    ]);
  });

  it('still disconnects when Notion refuses the revoke, without logging the token', async () => {
    await connect(ALICE, 'notion-grant-alice', 'bot-alice');
    post.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 500'), {
        response: { status: 500, data: { code: 'internal_server_error' } },
        config: { data: '{"token":"notion-grant-alice"}' },
      })
    );

    const res = await disconnect(ALICE);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(await repository.getNotionToken(String(ALICE))).toBeNull();
    expect(loggedText()).toContain('[notion] upstream token revoke failed');
    expect(loggedText()).not.toContain('notion-grant-alice');
  });

  it('calls nothing upstream when the account was not connected', async () => {
    const res = await disconnect(ALICE);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
  });
});

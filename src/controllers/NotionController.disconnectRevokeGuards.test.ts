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
  sealNotionGrant,
  storePendingNativeGrant,
} from '../test/notionConnectionsDatabase';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('../services/observability/instrumentedAxios', () => ({
  default: { post: vi.fn() },
}));

const ALICE = 7;
const BOB = 8;
const NOTION_REVOKE_URL = 'https://api.notion.com/v1/oauth/revoke';
const IN_TEN_MINUTES = () => new Date(Date.now() + 10 * 60 * 1000);
const TEN_MINUTES_AGO = () => new Date(Date.now() - 10 * 60 * 1000);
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

const controllerOn = (notionRepository: NotionRepository) =>
  new NotionController(new NotionService(notionRepository), notionRepository);

async function disconnect(owner: number, notionRepository = repository) {
  const res = fakeRes(owner);
  await controllerOn(notionRepository).disconnect({} as Request, res);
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
  repository = new NotionRepository(database);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.destroy();
});

describe('disconnecting Notion without revoking a connection still in use', () => {
  it('skips the revoke for a connection with no bot id and still removes it', async () => {
    await connectNotion(repository, BOB, 'notion-grant-bob', null);

    const res = await disconnect(BOB);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(BOB))).toBeNull();
    expect(loggedText()).toContain('no_bot_id');
  });

  it('calls nothing upstream when the integration credentials are missing, and still disconnects', async () => {
    vi.stubEnv('NOTION_CLIENT_SECRET', '');
    await connectNotion(repository, BOB, 'notion-grant-bob', 'bot-bob');

    const res = await disconnect(BOB);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(BOB))).toBeNull();
    expect(loggedText()).toContain('not_configured');
  });

  it("keeps the token another account's app connect is about to store", async () => {
    await connectNotion(repository, BOB, 'notion-grant-shared', 'bot-shared');
    await storePendingNativeGrant(
      database,
      ALICE,
      sealNotionGrant('notion-grant-shared', 'bot-shared'),
      IN_TEN_MINUTES()
    );

    const res = await disconnect(BOB);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(BOB))).toBeNull();
  });

  it("keeps the token when another account's pending app connect cannot be read", async () => {
    await connectNotion(repository, BOB, 'notion-grant-bob', 'bot-bob');
    await storePendingNativeGrant(
      database,
      ALICE,
      'not-a-sealed-grant',
      IN_TEN_MINUTES()
    );

    await disconnect(BOB);

    expect(revokeCalls()).toEqual([]);
  });

  it.each([
    [
      'for another Notion connection',
      () => sealNotionGrant('notion-grant-alice', 'bot-alice'),
      IN_TEN_MINUTES,
    ],
    [
      'that has expired',
      () => sealNotionGrant('notion-grant-bob', 'bot-bob'),
      TEN_MINUTES_AGO,
    ],
  ])(
    "revokes when another account's pending app connect is %s",
    async (_label, sealed, expiresAt) => {
      await connectNotion(repository, BOB, 'notion-grant-bob', 'bot-bob');
      await storePendingNativeGrant(database, ALICE, sealed(), expiresAt());

      await disconnect(BOB);

      expect(revokeCalls().map(([, , body]) => body)).toEqual([
        { token: 'notion-grant-bob' },
      ]);
    }
  );

  it('does not revoke when another account connects the same Notion bot while the disconnect runs', async () => {
    await connectNotion(repository, BOB, 'notion-grant-shared', 'bot-shared');
    class AliceConnectsDuringDisconnect extends NotionRepository {
      async deleteNotionData(owner: number | string): Promise<boolean> {
        const deleted = await super.deleteNotionData(owner);
        await connectNotion(this, ALICE, 'notion-grant-shared', 'bot-shared');
        return deleted;
      }
    }

    const res = await disconnect(
      BOB,
      new AliceConnectsDuringDisconnect(database)
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(ALICE))).toBe(
      'notion-grant-shared'
    );
    expect(await repository.getNotionToken(String(BOB))).toBeNull();
  });

  it('does not revoke when the second shared-connection check fails, and still disconnects', async () => {
    await connectNotion(repository, BOB, 'notion-grant-bob', 'bot-bob');
    class SecondHeldCheckFails extends NotionRepository {
      private heldChecks = 0;

      async isBotHeldByAnotherOwner(
        owner: number,
        botId: string
      ): Promise<boolean> {
        this.heldChecks += 1;
        if (this.heldChecks > 1) {
          throw new Error('database unavailable');
        }
        return super.isBotHeldByAnotherOwner(owner, botId);
      }
    }

    const res = await disconnect(BOB, new SecondHeldCheckFails(database));

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(BOB))).toBeNull();
    expect(loggedText()).toContain('read_failed');
    expect(loggedText()).not.toContain('notion-grant-bob');
  });

  it('does not revoke when the connection cannot be read, and still disconnects', async () => {
    await connectNotion(repository, BOB, 'notion-grant-bob', 'bot-bob');
    class ConnectionReadFails extends NotionRepository {
      async getNotionData(): Promise<never> {
        throw new Error('database unavailable');
      }
    }

    const res = await disconnect(BOB, new ConnectionReadFails(database));

    expect(res.status).toHaveBeenCalledWith(200);
    expect(revokeCalls()).toEqual([]);
    expect(await repository.getNotionToken(String(BOB))).toBeNull();
    expect(loggedText()).toContain('read_failed');
    expect(loggedText()).not.toContain('notion-grant-bob');
  });
});

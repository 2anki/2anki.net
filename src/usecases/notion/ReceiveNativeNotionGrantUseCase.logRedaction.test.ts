import { vi, type Mocked } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import { inspect } from 'node:util';
import { ReceiveNativeNotionGrantUseCase } from './ReceiveNativeNotionGrantUseCase';
import { NotionService } from '../../services/NotionService/NotionService';
import instrumentedAxios from '../../services/observability/instrumentedAxios';
import { mintNativeConnectSecret } from '../../services/NotionService/nativeConnect';
import type { INotionRepository } from '../../data_layer/NotionRespository';
import type {
  INotionNativeConnectRepository,
  NativeConnectAttempt,
} from '../../data_layer/NotionNativeConnectRepository';

vi.mock('../../services/observability/instrumentedAxios');

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;
const ORIGINAL_ENV = { ...process.env };
const CLIENT_SECRET = 'native-client-secret-9f3a';
const BASIC_CREDENTIAL = Buffer.from(`client-abc:${CLIENT_SECRET}`).toString(
  'base64'
);

beforeEach(() => {
  process.env.NOTION_CLIENT_ID = 'client-abc';
  process.env.NOTION_CLIENT_SECRET = CLIENT_SECRET;
  process.env.NOTION_REDIRECT_URI = 'https://2anki.net/api/notion/connect';
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  mockedAxios.post.mockReset();
  vi.restoreAllMocks();
});

function makeAttempts(): INotionNativeConnectRepository & {
  deleted: number[];
} {
  const deleted: number[] = [];
  const attempt: NativeConnectAttempt = {
    id: 7,
    owner: 42,
    challenge: 'challenge',
    pendingGrant: null,
    failedCompletions: 0,
    expiresAt: new Date('2026-12-25T12:10:00Z'),
  };
  return {
    deleted,
    async create() {},
    async claimState() {
      return attempt;
    },
    async storePendingGrant() {},
    async findByHandoffHash() {
      return null;
    },
    async recordFailedCompletion() {
      return 0;
    },
    async consume() {
      return false;
    },
    async delete(id: number) {
      deleted.push(id);
    },
    async deleteExpired() {
      return 0;
    },
    async deleteOldestForOwner() {
      return 0;
    },
  };
}

function makeNotionService(): NotionService {
  const repository: INotionRepository = {
    getNotionData: vi.fn().mockResolvedValue(null),
    saveNotionToken: vi.fn().mockResolvedValue(true),
    getNotionToken: vi.fn().mockResolvedValue(null),
    deleteBlocksByOwner: vi.fn().mockResolvedValue(0),
    deleteNotionData: vi.fn().mockResolvedValue(true),
    markTokenInvalid: vi.fn().mockResolvedValue(undefined),
    clearTokenInvalid: vi.fn().mockResolvedValue(undefined),
    setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    isBotHeldByAnotherOwner: vi.fn().mockResolvedValue(false),
  };
  return new NotionService(repository);
}

function rejectedTokenExchange(): AxiosError {
  const config = {
    url: 'https://api.notion.com/v1/oauth/token',
    auth: { username: 'client-abc', password: CLIENT_SECRET },
    data: JSON.stringify({ client_secret: CLIENT_SECRET }),
    headers: new AxiosHeaders({ 'Content-Type': 'application/json' }),
  };
  const request = { _header: `Authorization: Basic ${BASIC_CREDENTIAL}` };
  return new AxiosError(
    'Request failed with status code 401',
    'ERR_BAD_REQUEST',
    config,
    request,
    {
      status: 401,
      statusText: '',
      headers: {},
      config,
      request,
      data: { error: 'unauthorized_client' },
    }
  );
}

async function receiveWithFailingExchange() {
  const errorLog = vi
    .spyOn(console, 'error')
    .mockImplementation(() => undefined);
  mockedAxios.post.mockRejectedValue(rejectedTokenExchange());
  const attempts = makeAttempts();
  const useCase = new ReceiveNativeNotionGrantUseCase(
    attempts,
    makeNotionService(),
    () => new Date('2026-12-25T12:00:00Z')
  );

  const outcome = await useCase.execute(
    mintNativeConnectSecret(),
    'auth-code-123'
  );

  return {
    outcome,
    attempts,
    printed: inspect(errorLog.mock.calls, { depth: null }),
  };
}

describe('ReceiveNativeNotionGrantUseCase exchange failure log', () => {
  it('logs the failure summary with the HTTP status', async () => {
    const { printed } = await receiveWithFailingExchange();

    expect(printed).toContain('[notion] native connect exchange failed');
    expect(printed).toContain('status: 401');
    expect(printed).toContain("providerCode: 'unauthorized_client'");
  });

  it('keeps the client secret and Basic credential out of the log', async () => {
    const { printed } = await receiveWithFailingExchange();

    expect(printed).not.toContain(CLIENT_SECRET);
    expect(printed).not.toContain(BASIC_CREDENTIAL);
  });

  it('does not print the raw axios config or request', async () => {
    const { printed } = await receiveWithFailingExchange();

    expect(printed).not.toContain('api.notion.com/v1/oauth/token');
    expect(printed).not.toContain('_header');
    expect(printed).not.toContain('AxiosHeaders');
  });

  it('drops the attempt and reports connect_failed for the owner', async () => {
    const { outcome, attempts } = await receiveWithFailingExchange();

    expect(outcome).toEqual({ outcome: 'connect_failed', owner: 42 });
    expect(attempts.deleted).toEqual([7]);
  });
});

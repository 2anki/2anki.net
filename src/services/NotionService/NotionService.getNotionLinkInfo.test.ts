import { vi } from 'vitest';
import { NotionService } from './NotionService';
import type { INotionRepository } from '../../data_layer/NotionRespository';

function makeRepo(
  overrides: Partial<INotionRepository> = {}
): INotionRepository {
  return {
    getNotionData: vi.fn().mockResolvedValue(null),
    saveNotionToken: vi.fn().mockResolvedValue(true),
    getNotionToken: vi.fn().mockResolvedValue(null),
    deleteBlocksByOwner: vi.fn().mockResolvedValue(0),
    deleteNotionData: vi.fn().mockResolvedValue(true),
    markTokenInvalid: vi.fn().mockResolvedValue(undefined),
    clearTokenInvalid: vi.fn().mockResolvedValue(undefined),
    setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    isBotHeldByAnotherOwner: vi.fn().mockResolvedValue(false),
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv('NOTION_CLIENT_ID', 'client-abc');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'secret-xyz');
  vi.stubEnv('NOTION_REDIRECT_URI', 'https://2anki.net/api/notion/connect');
  vi.stubEnv('SECRET', 'link-info-secret');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getNotionLinkInfo', () => {
  it('returns isConnected: false when no token row exists', async () => {
    const repo = makeRepo({ getNotionData: vi.fn().mockResolvedValue(null) });
    const service = new NotionService(repo);
    const result = await service.getNotionLinkInfo(1);
    expect(result.isConnected).toBe(false);
  });

  it('returns isConnected: true when a valid token row exists', async () => {
    const repo = makeRepo({
      getNotionData: vi.fn().mockResolvedValue({
        token: 'some-token',
        workspace_name: 'My Workspace',
        invalidated_at: null,
        owner: 1,
        created_at: new Date(),
        token_type: 'bearer',
        bot_id: 'bot',
        workspace_icon: null,
        workspace_id: 'ws-1',
        notion_owner: null,
      }),
    });
    const service = new NotionService(repo);
    const result = await service.getNotionLinkInfo(1);
    expect(result.isConnected).toBe(true);
    expect(result.workspace).toBe('My Workspace');
  });

  it('hands the web flow an absolute start URL on the callback host, so any caller can open it', async () => {
    const service = new NotionService(makeRepo());
    const result = await service.getNotionLinkInfo(1);
    expect(result.link).toBe('https://2anki.net/api/notion/connect/init');
  });

  it('falls back to the start path when the redirect URI is unset', async () => {
    vi.stubEnv('NOTION_REDIRECT_URI', '');
    const service = new NotionService(makeRepo());
    const result = await service.getNotionLinkInfo(1);
    expect(result.link).toBe('/api/notion/connect/init');
  });

  it('points to the Notion page on the callback host', () => {
    const service = new NotionService(makeRepo());
    expect(service.webNotionPageLink()).toBe('https://2anki.net/notion');
  });

  it('falls back to the Notion page path when the redirect URI is unset', () => {
    vi.stubEnv('NOTION_REDIRECT_URI', '');
    const service = new NotionService(makeRepo());
    expect(service.webNotionPageLink()).toBe('/notion');
  });

  it('returns isConnected: false when token row has invalidated_at set', async () => {
    const repo = makeRepo({
      getNotionData: vi.fn().mockResolvedValue({
        token: 'stale-token',
        workspace_name: 'My Workspace',
        invalidated_at: new Date('2026-01-01T00:00:00Z'),
        owner: 1,
        created_at: new Date(),
        token_type: 'bearer',
        bot_id: 'bot',
        workspace_icon: null,
        workspace_id: 'ws-1',
        notion_owner: null,
      }),
    });
    const service = new NotionService(repo);
    const result = await service.getNotionLinkInfo(1);
    expect(result.isConnected).toBe(false);
  });
});

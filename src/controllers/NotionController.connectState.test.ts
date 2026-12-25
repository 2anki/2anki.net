import { vi, type Mock } from 'vitest';
import type { Request, Response } from 'express';

import NotionController from './NotionController';
import { NotionService } from '../services/NotionService/NotionService';
import type { INotionRepository } from '../data_layer/NotionRespository';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import {
  NOTION_CONNECT_STATE_COOKIE,
  NOTION_STATE_COOKIE,
} from '../lib/auth/oauthState';
import crypto from 'node:crypto';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('../services/observability/instrumentedAxios', () => ({
  default: { post: vi.fn() },
}));

const OWNER = 42;
const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';

type FakeRes = Response & {
  redirect: Mock;
  cookie: Mock;
  clearCookie: Mock;
  status: Mock;
  json: Mock;
  send: Mock;
};

function fakeRes(owner: number | null = OWNER): FakeRes {
  const res = {
    locals: owner == null ? {} : { owner },
    redirect: vi.fn(),
    cookie: vi.fn(),
    clearCookie: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
    send: vi.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  res.send.mockReturnValue(res);
  return res as unknown as FakeRes;
}

function fakeReq(
  query: Record<string, unknown>,
  cookies: Record<string, unknown> = {}
): Request {
  return { query, cookies } as unknown as Request;
}

function build() {
  const repo: INotionRepository = {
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
  const controller = new NotionController(new NotionService(repo));
  return { controller, repo };
}

function startConnect(controller: NotionController) {
  const res = fakeRes();
  controller.startConnect(fakeReq({}), res);
  const location = res.redirect.mock.calls[0]?.[0] as string;
  const issued = res.cookie.mock.calls.find(
    ([name]) => name === NOTION_CONNECT_STATE_COOKIE
  );
  return { res, location, issued };
}

const ISSUED_AT = new Date('2026-12-12T10:00:00Z');

function previouslyIssuedNativeState(owner: number, secret: string) {
  const payload = `${owner}:${ISSUED_AT.getTime()}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  return `native:${payload}:${signature}`;
}

const notionTokenExchanges = () =>
  (instrumentedAxios.post as Mock).mock.calls.filter(
    ([, url]) => url === NOTION_TOKEN_URL
  );

beforeEach(() => {
  vi.stubEnv('NOTION_CLIENT_ID', 'client-abc');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'secret-xyz');
  vi.stubEnv('NOTION_REDIRECT_URI', 'https://2anki.net/api/notion/connect');
  vi.stubEnv('SECRET', 'connect-state-secret');
  (instrumentedAxios.post as Mock).mockReset();
  (instrumentedAxios.post as Mock).mockResolvedValue({
    data: { access_token: 'notion-token', workspace_name: 'Workspace' },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('web Notion connect binds its state to the browser', () => {
  it.each([
    ['a signed-in user', OWNER],
    ['a signed-out visitor', null],
  ])(
    'get-notion-link hands %s the start URL on the callback host, not a Notion URL',
    async (_who, owner) => {
      const { controller } = build();
      const res = fakeRes(owner);

      await controller.getNotionLink(fakeReq({}), res);

      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          link: 'https://2anki.net/api/notion/connect/init',
        })
      );
      expect(res.cookie).not.toHaveBeenCalled();
    }
  );

  it('the start path sends the browser to Notion with a connect: state and a ten-minute httpOnly Lax cookie', () => {
    const { controller } = build();

    const { location, issued } = startConnect(controller);

    const url = new URL(location);
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://api.notion.com/v1/oauth/authorize'
    );
    expect(url.searchParams.get('client_id')).toBe('client-abc');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://2anki.net/api/notion/connect'
    );
    const nonce = issued?.[1] as string;
    expect(url.searchParams.get('state')).toBe(`connect:${nonce}`);
    expect(issued?.[2]).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/',
      maxAge: 10 * 60 * 1000,
    });
  });

  it('marks the start cookie Secure in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const { controller } = build();

    const { issued } = startConnect(controller);

    expect(issued?.[2]).toMatchObject({ secure: true });
  });

  it.each(['NOTION_CLIENT_ID', 'NOTION_REDIRECT_URI'])(
    'sends the browser back to /notion when %s is unset',
    (name) => {
      vi.stubEnv(name, '');
      const { controller } = build();

      const { res, issued } = startConnect(controller);

      expect(res.redirect).toHaveBeenCalledWith('/notion');
      expect(issued).toBeUndefined();
    }
  );

  it('connects the workspace when the callback state matches the cookie it was handed', async () => {
    const { controller, repo } = build();
    const { location, issued } = startConnect(controller);
    const state = new URL(location).searchParams.get('state');
    const res = fakeRes();

    await controller.connect(
      fakeReq(
        { code: 'auth-code', state },
        { [NOTION_CONNECT_STATE_COOKIE]: issued?.[1] }
      ),
      res
    );

    expect(notionTokenExchanges()).toHaveLength(1);
    expect(repo.saveNotionToken).toHaveBeenCalledWith(
      OWNER,
      expect.objectContaining({ access_token: 'notion-token' }),
      expect.any(Function)
    );
    expect(res.redirect).toHaveBeenCalledWith('/notion');
    expect(res.clearCookie).toHaveBeenCalledWith(
      NOTION_CONNECT_STATE_COOKIE,
      expect.objectContaining({ httpOnly: true, path: '/' })
    );
  });

  it.each([
    ['no state and no cookie', {}, {}],
    [
      'no state, with a cookie',
      {},
      { [NOTION_CONNECT_STATE_COOKIE]: 'nonce-1' },
    ],
    [
      'the empty state Notion sends for a Marketplace install',
      { state: '' },
      {},
    ],
  ])(
    'restarts a web callback with %s through the start path and links no workspace',
    async (_case, query, cookies) => {
      const { controller, repo } = build();
      const res = fakeRes();

      await controller.connect(
        fakeReq({ code: 'auth-code', ...query }, cookies),
        res
      );

      expect(notionTokenExchanges()).toHaveLength(0);
      expect(repo.saveNotionToken).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith('/api/notion/connect/init');
      expect(res.clearCookie).toHaveBeenCalledWith(
        NOTION_CONNECT_STATE_COOKIE,
        expect.objectContaining({ httpOnly: true, path: '/' })
      );
    }
  );

  it('connects a Marketplace install on its second pass, once the start path has bound a state', async () => {
    const { controller, repo } = build();
    const first = fakeRes();
    await controller.connect(
      fakeReq({ code: 'install-code', state: '' }),
      first
    );
    expect(first.redirect).toHaveBeenCalledWith('/api/notion/connect/init');

    const { location, issued } = startConnect(controller);
    const res = fakeRes();
    await controller.connect(
      fakeReq(
        {
          code: 'auth-code',
          state: new URL(location).searchParams.get('state'),
        },
        { [NOTION_CONNECT_STATE_COOKIE]: issued?.[1] }
      ),
      res
    );

    expect(notionTokenExchanges()).toHaveLength(1);
    expect(repo.saveNotionToken).toHaveBeenCalledTimes(1);
    expect(res.redirect).toHaveBeenCalledWith('/notion');
  });

  it.each([
    ['a state but no cookie', { state: 'connect:nonce-1' }, {}],
    [
      'a wrong state',
      { state: 'connect:nonce-2' },
      { [NOTION_CONNECT_STATE_COOKIE]: 'nonce-1' },
    ],
    [
      'the bare nonce without the connect: prefix',
      { state: 'nonce-1' },
      { [NOTION_CONNECT_STATE_COOKIE]: 'nonce-1' },
    ],
    [
      'an empty cookie and an empty nonce',
      { state: 'connect:' },
      { [NOTION_CONNECT_STATE_COOKIE]: '' },
    ],
  ])(
    'refuses a web callback with %s and links no workspace',
    async (_case, query, cookies) => {
      const { controller, repo } = build();
      const res = fakeRes();

      await controller.connect(
        fakeReq({ code: 'auth-code', ...query }, cookies),
        res
      );

      expect(notionTokenExchanges()).toHaveLength(0);
      expect(repo.saveNotionToken).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith('/notion');
      expect(res.clearCookie).toHaveBeenCalledWith(
        NOTION_CONNECT_STATE_COOKIE,
        expect.objectContaining({ httpOnly: true, path: '/' })
      );
    }
  );

  it('clears the connect cookie when the user cancels on Notion and no code comes back', async () => {
    const { controller, repo } = build();
    const res = fakeRes();

    await controller.connect(
      fakeReq(
        { error: 'access_denied', state: 'connect:nonce-1' },
        { [NOTION_CONNECT_STATE_COOKIE]: 'nonce-1' }
      ),
      res
    );

    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith('/notion');
    expect(res.clearCookie).toHaveBeenCalledWith(
      NOTION_CONNECT_STATE_COOKIE,
      expect.objectContaining({ httpOnly: true, path: '/' })
    );
  });

  it('a state minted for one browser cannot connect in another', async () => {
    const { controller, repo } = build();
    const { location } = startConnect(controller);
    const victimState = new URL(location).searchParams.get('state');
    const { issued: otherBrowserCookie } = startConnect(controller);
    const res = fakeRes();

    await controller.connect(
      fakeReq(
        { code: 'auth-code', state: victimState },
        { [NOTION_CONNECT_STATE_COOKIE]: otherBrowserCookie?.[1] }
      ),
      res
    );

    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith('/notion');
  });

  it('links the workspace once when the browser repeats a connect callback that already succeeded', async () => {
    const { controller, repo } = build();
    const { location, issued } = startConnect(controller);
    const state = new URL(location).searchParams.get('state');
    const callback = { code: 'auth-code', state };
    await controller.connect(
      fakeReq(callback, { [NOTION_CONNECT_STATE_COOKIE]: issued?.[1] }),
      fakeRes()
    );
    const repeat = fakeRes();

    await controller.connect(fakeReq(callback, {}), repeat);

    expect(notionTokenExchanges()).toHaveLength(1);
    expect(repo.saveNotionToken).toHaveBeenCalledTimes(1);
    expect(repeat.redirect).toHaveBeenCalledWith('/notion');
  });

  it('sends a signed-out callback to sign in and links nothing', async () => {
    const { controller, repo } = build();
    const { location, issued } = startConnect(controller);
    const state = new URL(location).searchParams.get('state');
    const res = fakeRes(null);

    await controller.connect(
      fakeReq(
        { code: 'auth-code', state },
        { [NOTION_CONNECT_STATE_COOKIE]: issued?.[1] }
      ),
      res
    );

    expect(notionTokenExchanges()).toHaveLength(0);
    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith('/login?redirect=%2Fnotion');
    expect(res.clearCookie).toHaveBeenCalledWith(
      NOTION_CONNECT_STATE_COOKIE,
      expect.objectContaining({ httpOnly: true })
    );
  });

  it('sends a signed-out Marketplace install to sign in and exchanges no code', async () => {
    const { controller, repo } = build();
    const res = fakeRes(null);

    await controller.connect(fakeReq({ code: 'install-code', state: '' }), res);

    expect(notionTokenExchanges()).toHaveLength(0);
    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith('/login?redirect=%2Fnotion');
    expect(res.status).not.toHaveBeenCalled();
  });

  it('leaves the Notion sign-in state and its cookie to the sign-in callback', async () => {
    const { controller, repo } = build();
    const res = fakeRes();

    await controller.connect(
      fakeReq(
        { code: 'auth-code', state: 'login:nonce-1' },
        { [NOTION_STATE_COOKIE]: 'nonce-1' }
      ),
      res
    );

    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(
      '/api/users/auth/notion?code=auth-code&state=login%3Anonce-1'
    );
  });
});

describe('an app build that sends no challenge reads its connection and cannot connect', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(ISSUED_AT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('get-notion-link tells a connected app its workspace', async () => {
    const { controller, repo } = build();
    (repo.getNotionData as Mock).mockResolvedValue({
      token: 'stored-token',
      workspace_name: 'Workspace',
      invalidated_at: null,
    });
    const res = fakeRes();

    await controller.getNotionLink(fakeReq({ client: 'native' }), res);

    expect(repo.getNotionData).toHaveBeenCalledWith(OWNER);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({
      link: 'https://2anki.net/notion',
      isConnected: true,
      workspace: 'Workspace',
    });
  });

  it('get-notion-link sends a not-connected app to the Notion page on 2anki.net', async () => {
    const { controller } = build();
    const res = fakeRes();

    await controller.getNotionLink(fakeReq({ client: 'native' }), res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({
      link: 'https://2anki.net/notion',
      isConnected: false,
      workspace: null,
    });
  });

  it('get-notion-link reports an invalidated token to the app as not connected', async () => {
    const { controller, repo } = build();
    (repo.getNotionData as Mock).mockResolvedValue({
      token: 'stored-token',
      workspace_name: 'Workspace',
      invalidated_at: new Date('2026-12-01T00:00:00Z'),
    });
    const res = fakeRes();

    await controller.getNotionLink(fakeReq({ client: 'native' }), res);

    expect(res.send).toHaveBeenCalledWith({
      link: 'https://2anki.net/notion',
      isConnected: false,
      workspace: 'Workspace',
    });
  });

  it('get-notion-link issues the app no connect state and changes no connection', async () => {
    const { controller, repo } = build();
    const res = fakeRes();

    await controller.getNotionLink(fakeReq({ client: 'native' }), res);

    expect(res.cookie).not.toHaveBeenCalled();
    expect(notionTokenExchanges()).toHaveLength(0);
    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(repo.deleteNotionData).not.toHaveBeenCalled();
  });

  it('get-notion-link still asks a signed-out app to sign in', async () => {
    const { controller } = build();
    const res = fakeRes(null);

    await controller.getNotionLink(fakeReq({ client: 'native' }), res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'auth_required_for_native' })
    );
  });

  it('get-notion-link still reports an existing connection to the web', async () => {
    const { controller, repo } = build();
    (repo.getNotionData as Mock).mockResolvedValue({
      token: 'stored-token',
      workspace_name: 'Workspace',
      invalidated_at: null,
    });
    const res = fakeRes();

    await controller.getNotionLink(fakeReq({}), res);

    expect(res.send).toHaveBeenCalledWith({
      link: 'https://2anki.net/api/notion/connect/init',
      isConnected: true,
      workspace: 'Workspace',
    });
  });

  it.each([
    ['a signed-out callback', null],
    ['a callback signed in as the state owner', 7],
    ['a callback signed in as another account', OWNER],
  ])(
    'refuses a previously issued native state on %s without exchanging the code',
    async (_case, owner) => {
      const { controller, repo } = build();
      const res = fakeRes(owner);
      const state = previouslyIssuedNativeState(7, 'connect-state-secret');

      await controller.connect(fakeReq({ code: 'auth-code', state }), res);

      expect(notionTokenExchanges()).toHaveLength(0);
      expect(repo.saveNotionToken).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith(
        'twoanki://x-callback-url/notion-connected?error=invalid_state'
      );
    }
  );

  it.each([
    ['a bare native state', 'native'],
    ['a malformed native state', 'native:7:1:not-a-signature'],
  ])('refuses %s without exchanging the code', async (_case, state) => {
    const { controller, repo } = build();
    const res = fakeRes();

    await controller.connect(fakeReq({ code: 'auth-code', state }), res);

    expect(notionTokenExchanges()).toHaveLength(0);
    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(
      'twoanki://x-callback-url/notion-connected?error=invalid_state'
    );
  });

  it('leaves an existing connection in place when it refuses a native state', async () => {
    const { controller, repo } = build();
    const res = fakeRes();
    const state = previouslyIssuedNativeState(OWNER, 'connect-state-secret');

    await controller.connect(fakeReq({ code: 'auth-code', state }), res);

    expect(repo.saveNotionToken).not.toHaveBeenCalled();
    expect(repo.deleteNotionData).not.toHaveBeenCalled();
    expect(repo.deleteBlocksByOwner).not.toHaveBeenCalled();
    expect(repo.markTokenInvalid).not.toHaveBeenCalled();
    expect(repo.clearTokenInvalid).not.toHaveBeenCalled();
  });
});

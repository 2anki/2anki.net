import { vi, type Mock } from 'vitest';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';

import { KnexOAuthProvider, McpOAuthDeps } from './KnexOAuthProvider';
import type { StoredAuthorizationCode } from '../../../data_layer/McpAuthorizationCodeRepository';
import { hashSecret } from './tokens';
import { track } from '../../events/track';

vi.mock('../../events/track', () => ({ track: vi.fn() }));

const trackMock = track as Mock;

const RESOURCE = 'https://2anki.net/mcp';
const NOW = new Date('2026-07-18T00:00:00.000Z');
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

const CLIENT: OAuthClientInformationFull = {
  client_id: 'client-1',
  redirect_uris: [REDIRECT],
  token_endpoint_auth_method: 'none',
};

const ACCOUNTS = {
  free: { id: 7, email: 'free@example.com', patreon: false },
  paying: { id: 8, email: 'paying@example.com', patreon: false },
  lifetime: { id: 9, email: 'lifetime@example.com', patreon: true },
};

const ACTIVE_SUBSCRIBERS = new Set([ACCOUNTS.paying.id]);

function providerRedeemingCodeFor(userId: number, code: string) {
  const row: StoredAuthorizationCode = {
    id: 1,
    client_id: 'client-1',
    user_id: userId,
    redirect_uri: REDIRECT,
    code_challenge: 'chal',
    scopes: ['mcp'],
    resource: RESOURCE,
    expires_at: new Date('2026-07-18T00:04:00.000Z'),
    consumed_at: null,
  };
  const codeRepo = {
    findByHash: vi.fn(async (hash: string) =>
      hash === hashSecret(code) ? row : null
    ),
  } as unknown as McpOAuthDeps['codeRepo'];
  const tokenRepo = {
    redeemAuthorizationCode: vi.fn(async () => true),
  } as unknown as McpOAuthDeps['tokenRepo'];
  const usersRepo = {
    getById: vi.fn(async (id: string) => {
      const account = Object.values(ACCOUNTS).find((a) => String(a.id) === id);
      return account == null
        ? null
        : { ...account, subscriber: ACTIVE_SUBSCRIBERS.has(account.id) };
    }),
  } as unknown as McpOAuthDeps['usersRepo'];
  return new KnexOAuthProvider({
    clientRepo: {} as McpOAuthDeps['clientRepo'],
    codeRepo,
    tokenRepo,
    authService: {} as McpOAuthDeps['authService'],
    usersRepo,
    config: {
      resourceUrl: new URL(RESOURCE),
      loginPath: '/login',
      authorizePath: '/authorize',
      consentSecret: 'test-consent-secret',
    },
    now: () => NOW,
  });
}

describe('KnexOAuthProvider connection event across plans', () => {
  beforeEach(() => {
    trackMock.mockReset();
  });

  it.each(Object.entries(ACCOUNTS))(
    'records the same connection event for a %s account',
    async (_plan, account) => {
      const provider = providerRedeemingCodeFor(account.id, 'the-code');

      const tokens = await provider.exchangeAuthorizationCode(
        CLIENT,
        'the-code',
        undefined,
        REDIRECT
      );

      expect(tokens.token_type).toBe('bearer');
      expect(
        trackMock.mock.calls.filter(
          ([name]) => name === 'mcp_connection_completed'
        )
      ).toEqual([
        [
          'mcp_connection_completed',
          {
            userId: account.id,
            props: { assistant: 'claude', client_id: 'client-1' },
          },
        ],
      ]);
    }
  );
});

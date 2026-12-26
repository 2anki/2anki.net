import crypto from 'node:crypto';
import Knex from 'knex';
import { vi } from 'vitest';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidGrantError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';

import KnexConfig from '../../../KnexConfig';
import UsersRepository from '../../../data_layer/UsersRepository';
import {
  McpTokenRepository,
  StoredToken,
} from '../../../data_layer/McpTokenRepository';
import {
  McpAuthorizationCodeRepository,
  StoredAuthorizationCode,
} from '../../../data_layer/McpAuthorizationCodeRepository';
import { McpOAuthClientRepository } from '../../../data_layer/McpOAuthClientRepository';
import type AuthenticationService from '../../AuthenticationService';
import { KnexOAuthProvider } from './KnexOAuthProvider';
import { REFRESH_TOKEN_REUSE_GRACE_SECONDS, hashSecret } from './tokens';

vi.mock('../../events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const RESOURCE = 'https://2anki.net/mcp';
const REDIRECT_URI = 'https://claude.ai/callback';
const NOW = new Date('2030-01-01T12:00:00.000Z');
const LATER = new Date('2030-02-01T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';

class TokenRepoPausedAfterLookup extends McpTokenRepository {
  constructor(
    database: Knex.Knex,
    private readonly afterLookup: () => Promise<void>
  ) {
    super(database);
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<StoredToken | null> {
    const row = await super.findRefreshTokenByHash(tokenHash);
    await this.afterLookup();
    return row;
  }
}

class CodeRepoPausedAfterLookup extends McpAuthorizationCodeRepository {
  constructor(
    database: Knex.Knex,
    private readonly afterLookup: () => Promise<void>
  ) {
    super(database);
  }

  async findByHash(codeHash: string): Promise<StoredAuthorizationCode | null> {
    const row = await super.findByHash(codeHash);
    await this.afterLookup();
    return row;
  }
}

function barrier(parties: number): () => Promise<void> {
  let arrived = 0;
  let release: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived === parties) {
      release();
    }
    await opened;
  };
}

(RUN_INTEGRATION ? describe : describe.skip)(
  'KnexOAuthProvider token minting against a concurrent revocation (integration)',
  () => {
    const db = Knex(KnexConfig);
    const usersRepo = new UsersRepository(db);
    let sequence = 0;
    let userId: number;
    let client: OAuthClientInformationFull;

    const unique = (label: string) =>
      `${label}-${process.pid}-${Date.now()}-${sequence++}`;

    function providerWith(overrides: {
      tokenRepo?: McpTokenRepository;
      codeRepo?: McpAuthorizationCodeRepository;
      now?: Date;
    }) {
      const now = overrides.now ?? NOW;
      return new KnexOAuthProvider({
        clientRepo: new McpOAuthClientRepository(db),
        codeRepo: overrides.codeRepo ?? new McpAuthorizationCodeRepository(db),
        tokenRepo: overrides.tokenRepo ?? new McpTokenRepository(db),
        authService: {} as AuthenticationService,
        usersRepo,
        config: {
          resourceUrl: new URL(RESOURCE),
          loginPath: '/login',
          authorizePath: '/mcp/authorize',
          consentSecret: 'test-consent-secret',
        },
        now: () => now,
      });
    }

    async function seedRefreshToken(token: string): Promise<void> {
      await db('mcp_refresh_tokens').insert({
        token_hash: hashSecret(token),
        client_id: client.client_id,
        user_id: userId,
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: LATER,
      });
    }

    async function seedCode(code: string): Promise<void> {
      await db('mcp_authorization_codes').insert({
        code_hash: hashSecret(code),
        client_id: client.client_id,
        user_id: userId,
        redirect_uri: REDIRECT_URI,
        code_challenge: 'challenge',
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: LATER,
      });
    }

    async function liveTokenCount(): Promise<number> {
      const [access] = await db('mcp_access_tokens')
        .where({ user_id: userId })
        .whereNull('revoked_at')
        .count<{ count: string }[]>('id as count');
      const [refresh] = await db('mcp_refresh_tokens')
        .where({ user_id: userId })
        .whereNull('revoked_at')
        .count<{ count: string }[]>('id as count');
      return Number(access.count) + Number(refresh.count);
    }

    const confirmEmail = async () => {
      await usersRepo.markEmailVerifiedEndingEarlierAccess(String(userId));
    };

    beforeEach(async () => {
      const [row] = await db('users')
        .insert({
          name: 'mcp-race-test',
          email: `${unique('mcp-race')}@example.com`,
          password: SAMPLE_HASH,
          email_verified: false,
        })
        .returning('id');
      userId = row.id;
      const clientId = unique('race-client').slice(0, 64);
      await new McpOAuthClientRepository(db).create({
        client_id: clientId,
        client_name: 'Race test',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'mcp',
        token_endpoint_auth_method: 'none',
        metadata: {},
        client_id_issued_at: Math.floor(NOW.getTime() / 1000),
      });
      client = {
        client_id: clientId,
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
      };
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await db('users').where({ id: userId }).del();
      await db('mcp_oauth_clients')
        .where({ client_id: client.client_id })
        .del();
    });

    afterAll(() => db.destroy());

    it('a refresh issues a pair that verifies, and the old refresh token no longer works', async () => {
      const provider = providerWith({});
      await seedRefreshToken('legit-refresh');

      const rotated = await provider.exchangeRefreshToken(
        client,
        'legit-refresh'
      );

      const info = await provider.verifyAccessToken(rotated.access_token);
      expect(info.extra?.userId).toBe(userId);
      await expect(
        provider.exchangeRefreshToken(client, 'legit-refresh')
      ).rejects.toBeInstanceOf(InvalidGrantError);
      await expect(
        provider.exchangeRefreshToken(client, rotated.refresh_token!)
      ).resolves.toMatchObject({ token_type: 'bearer' });
    });

    it('a refresh whose token is revoked by a first email confirmation after lookup issues nothing', async () => {
      const provider = providerWith({
        tokenRepo: new TokenRepoPausedAfterLookup(db, confirmEmail),
      });
      await seedRefreshToken('raced-refresh');

      await expect(
        provider.exchangeRefreshToken(client, 'raced-refresh')
      ).rejects.toBeInstanceOf(InvalidGrantError);
      expect(await liveTokenCount()).toBe(0);
    });

    it('two refreshes of one token in flight together: exactly one gets a pair', async () => {
      const provider = providerWith({
        tokenRepo: new TokenRepoPausedAfterLookup(db, barrier(2)),
      });
      await seedRefreshToken('twice-refresh');

      const results = await Promise.allSettled([
        provider.exchangeRefreshToken(client, 'twice-refresh'),
        provider.exchangeRefreshToken(client, 'twice-refresh'),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(await liveTokenCount()).toBe(2);
    });

    it('a rotated refresh token presented again after the grace window revokes the pair issued from it', async () => {
      await seedRefreshToken('stolen-refresh');
      const rotated = await providerWith({}).exchangeRefreshToken(
        client,
        'stolen-refresh'
      );
      const later = providerWith({
        now: new Date(NOW.getTime() + REFRESH_TOKEN_REUSE_GRACE_SECONDS * 1000),
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(
        later.exchangeRefreshToken(client, 'stolen-refresh')
      ).rejects.toBeInstanceOf(InvalidGrantError);

      expect(await liveTokenCount()).toBe(0);
      await expect(
        later.exchangeRefreshToken(client, rotated.refresh_token!)
      ).rejects.toBeInstanceOf(InvalidGrantError);
    });

    async function confirmationRevokedAt(token: string): Promise<Date> {
      const row = await db('mcp_refresh_tokens')
        .where({ token_hash: hashSecret(token) })
        .first('revoked_at');
      return new Date(row.revoked_at);
    }

    it('a token revoked by a first email confirmation, presented after the grace window, also revokes a connection made since', async () => {
      await seedRefreshToken('before-confirmation');
      await confirmEmail();
      await seedRefreshToken('reconnected');
      const revokedAt = await confirmationRevokedAt('before-confirmation');
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(
        providerWith({
          now: new Date(
            revokedAt.getTime() + REFRESH_TOKEN_REUSE_GRACE_SECONDS * 1000
          ),
        }).exchangeRefreshToken(client, 'before-confirmation')
      ).rejects.toBeInstanceOf(InvalidGrantError);

      expect(await liveTokenCount()).toBe(0);
    });

    it('a token revoked by a first email confirmation, presented inside the grace window, is refused and leaves a connection made since live', async () => {
      await seedRefreshToken('before-confirmation');
      await confirmEmail();
      await seedRefreshToken('reconnected');
      const revokedAt = await confirmationRevokedAt('before-confirmation');

      await expect(
        providerWith({ now: revokedAt }).exchangeRefreshToken(
          client,
          'before-confirmation'
        )
      ).rejects.toBeInstanceOf(InvalidGrantError);

      expect(await liveTokenCount()).toBe(1);
    });

    async function connect(code: string) {
      await seedCode(code);
      return providerWith({}).exchangeAuthorizationCode(
        client,
        code,
        undefined,
        REDIRECT_URI
      );
    }

    const afterGrace = (seconds = 0) =>
      providerWith({
        now: new Date(
          NOW.getTime() + (REFRESH_TOKEN_REUSE_GRACE_SECONDS + seconds) * 1000
        ),
      });

    describe('with two connections of one user and client', () => {
      it('a duplicate refresh inside the grace window revokes nothing', async () => {
        const first = await connect('connection-a');
        const other = await connect('connection-b');
        const rotated = await providerWith({}).exchangeRefreshToken(
          client,
          first.refresh_token!
        );
        vi.spyOn(console, 'info').mockImplementation(() => {});

        await expect(
          providerWith({
            now: new Date(NOW.getTime() + 30 * 1000),
          }).exchangeRefreshToken(client, first.refresh_token!)
        ).rejects.toBeInstanceOf(InvalidGrantError);

        expect(await liveTokenCount()).toBe(5);
        await expect(
          providerWith({}).exchangeRefreshToken(client, rotated.refresh_token!)
        ).resolves.toMatchObject({ token_type: 'bearer' });
        await expect(
          providerWith({}).exchangeRefreshToken(client, other.refresh_token!)
        ).resolves.toMatchObject({ token_type: 'bearer' });
      });

      it('a rotated token replayed after the grace window revokes its own family and leaves the other connection refreshing', async () => {
        const first = await connect('connection-a');
        const other = await connect('connection-b');
        const rotated = await providerWith({}).exchangeRefreshToken(
          client,
          first.refresh_token!
        );
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const later = afterGrace();

        await expect(
          later.exchangeRefreshToken(client, first.refresh_token!)
        ).rejects.toBeInstanceOf(InvalidGrantError);

        await expect(
          later.verifyAccessToken(rotated.access_token)
        ).rejects.toBeInstanceOf(InvalidTokenError);
        await expect(
          later.exchangeRefreshToken(client, rotated.refresh_token!)
        ).rejects.toBeInstanceOf(InvalidGrantError);
        await expect(
          later.verifyAccessToken(other.access_token)
        ).resolves.toMatchObject({ clientId: client.client_id });
        await expect(
          later.exchangeRefreshToken(client, other.refresh_token!)
        ).resolves.toMatchObject({ token_type: 'bearer' });
        expect(warn).toHaveBeenCalledWith(
          '[mcp-oauth] revoked refresh token presented again; revoked the grant',
          { grantType: 'refresh_token', revoked: 'family' }
        );
      });

      it('an older ancestor replayed after the grace window revokes the latest pair of its family', async () => {
        const first = await connect('connection-a');
        const other = await connect('connection-b');
        const second = await providerWith({}).exchangeRefreshToken(
          client,
          first.refresh_token!
        );
        const third = await providerWith({}).exchangeRefreshToken(
          client,
          second.refresh_token!
        );
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const later = afterGrace(3600);

        await expect(
          later.exchangeRefreshToken(client, first.refresh_token!)
        ).rejects.toBeInstanceOf(InvalidGrantError);

        await expect(
          later.exchangeRefreshToken(client, third.refresh_token!)
        ).rejects.toBeInstanceOf(InvalidGrantError);
        await expect(
          later.verifyAccessToken(third.access_token)
        ).rejects.toBeInstanceOf(InvalidTokenError);
        await expect(
          later.exchangeRefreshToken(client, other.refresh_token!)
        ).resolves.toMatchObject({ token_type: 'bearer' });
      });

      it('a token issued before token families, replayed after the grace window, still revokes every token of that user and client', async () => {
        await seedRefreshToken('issued-before-families');
        await providerWith({}).exchangeRefreshToken(
          client,
          'issued-before-families'
        );
        await connect('connection-b');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        await expect(
          afterGrace().exchangeRefreshToken(client, 'issued-before-families')
        ).rejects.toBeInstanceOf(InvalidGrantError);

        expect(await liveTokenCount()).toBe(0);
        expect(warn).toHaveBeenCalledWith(
          '[mcp-oauth] revoked refresh token presented again; revoked the grant',
          { grantType: 'refresh_token', revoked: 'user_client' }
        );
      });
    });

    it('a rotation keeps the family of the token it replaces', async () => {
      const first = await connect('connection-a');
      const rotated = await providerWith({}).exchangeRefreshToken(
        client,
        first.refresh_token!
      );

      const families = await db('mcp_refresh_tokens')
        .whereIn('token_hash', [
          hashSecret(first.refresh_token!),
          hashSecret(rotated.refresh_token!),
        ])
        .pluck('family_id');
      const accessFamily = await db('mcp_access_tokens')
        .where({ token_hash: hashSecret(rotated.access_token) })
        .first('family_id');

      expect(families).toHaveLength(2);
      expect(families[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(families[1]).toBe(families[0]);
      expect(accessFamily.family_id).toBe(families[0]);
    });

    it('a token family revoked by a first email confirmation, replayed after the grace window, leaves a connection made since live', async () => {
      const before = await connect('before-confirmation');
      await confirmEmail();
      const reconnected = await connect('reconnected');
      const revokedAt = await confirmationRevokedAt(before.refresh_token!);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const later = providerWith({
        now: new Date(
          revokedAt.getTime() + REFRESH_TOKEN_REUSE_GRACE_SECONDS * 1000
        ),
      });

      await expect(
        later.exchangeRefreshToken(client, before.refresh_token!)
      ).rejects.toBeInstanceOf(InvalidGrantError);

      expect(await liveTokenCount()).toBe(2);
      await expect(
        later.exchangeRefreshToken(client, reconnected.refresh_token!)
      ).resolves.toMatchObject({ token_type: 'bearer' });
    });

    it('a code exchange issues a pair that verifies', async () => {
      const provider = providerWith({});
      await seedCode('legit-code');

      const tokens = await provider.exchangeAuthorizationCode(
        client,
        'legit-code',
        undefined,
        REDIRECT_URI
      );

      const info = await provider.verifyAccessToken(tokens.access_token);
      expect(info.extra?.userId).toBe(userId);
      expect(await liveTokenCount()).toBe(2);
    });

    it('a code consumed by a first email confirmation after lookup issues nothing', async () => {
      const provider = providerWith({
        codeRepo: new CodeRepoPausedAfterLookup(db, confirmEmail),
      });
      await seedCode('raced-code');

      await expect(
        provider.exchangeAuthorizationCode(
          client,
          'raced-code',
          undefined,
          REDIRECT_URI
        )
      ).rejects.toBeInstanceOf(InvalidGrantError);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a code consumed by an email confirmation and then presented is refused and revokes nothing', async () => {
      await seedCode('confirmed-code');
      await confirmEmail();
      const otherFamily = crypto.randomUUID();
      for (const table of ['mcp_access_tokens', 'mcp_refresh_tokens']) {
        await db(table).insert({
          token_hash: hashSecret(unique(table)),
          client_id: client.client_id,
          user_id: userId,
          scopes: JSON.stringify(['mcp']),
          resource: RESOURCE,
          expires_at: LATER,
          family_id: otherFamily,
        });
      }
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(
        providerWith({}).exchangeAuthorizationCode(
          client,
          'confirmed-code',
          undefined,
          REDIRECT_URI
        )
      ).rejects.toBeInstanceOf(InvalidGrantError);
      expect(await liveTokenCount()).toBe(2);
    });
  }
);

import { Response } from 'express';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
  OAuthError,
  ServerError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';

import AuthenticationService from '../../AuthenticationService';
import { trackingAllowedFor } from '../../../lib/http/consentRegion';
import {
  asMcpAuthorizeReturn,
  rememberMcpLoginReturn,
  takeMcpLoginReturn,
} from '../../../lib/mcp/loginReturn';
import UsersRepository from '../../../data_layer/UsersRepository';
import { IMcpOAuthClientRepository } from '../../../data_layer/McpOAuthClientRepository';
import {
  IMcpAuthorizationCodeRepository,
  StoredAuthorizationCode,
} from '../../../data_layer/McpAuthorizationCodeRepository';
import { track } from '../../events/track';
import {
  IMcpTokenRepository,
  NewTokenPair,
  StoredToken,
} from '../../../data_layer/McpTokenRepository';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_CODE_TTL_SECONDS,
  REFRESH_TOKEN_REUSE_GRACE_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  familyIdForAuthorizationCode,
  generateAccessToken,
  generateAuthorizationCode,
  generateClientId,
  generateRefreshToken,
  hashSecret,
} from './tokens';
import {
  computeConsentToken,
  consentTokenMatches,
  renderConsentPage,
} from './consent';
import { assertValidRedirectUris } from './redirectUris';
import {
  ClientMetadataDocumentError,
  ClientMetadataDocumentResolver,
  isCimdStorageId,
  isClientMetadataDocumentId,
  storageClientIdFor,
} from './clientMetadataDocument';

const MAX_CLIENT_NAME_LENGTH = 255;
const MAX_CLIENT_METADATA_BYTES = 16 * 1024;

export interface McpOAuthConfig {
  resourceUrl: URL;
  loginPath: string;
  authorizePath: string;
  consentSecret: string;
}

export interface McpOAuthDeps {
  clientRepo: IMcpOAuthClientRepository;
  codeRepo: IMcpAuthorizationCodeRepository;
  tokenRepo: IMcpTokenRepository;
  authService: AuthenticationService;
  usersRepo: UsersRepository;
  config: McpOAuthConfig;
  now?: () => Date;
  clientMetadataResolver?: ClientMetadataDocumentResolver;
}

// The SDK's token handler answers a non-OAuth error or a ServerError with a
// bare 500 and logs nothing, so this is the only record of one.
async function logUnexpectedTokenFailure<T>(
  grantType: string,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof OAuthError) || error instanceof ServerError) {
      console.error('[mcp-oauth] token exchange failed', {
        grantType,
        errorClass:
          error instanceof Error ? error.constructor.name : typeof error,
      });
    }
    throw error;
  }
}

// A client that authorized without naming a scope got the default, which is
// the one scope the server advertises (RFC 6749 section 3.3).
const DEFAULT_GRANT_SCOPES = ['mcp'];

// RFC 6749 section 6: a refresh may narrow the grant, never widen it.
function grantedScopesFor(
  granted: string[],
  requested: string[] | undefined
): string[] {
  const named = (requested ?? []).filter((scope) => scope.length > 0);
  if (named.length === 0) {
    return granted;
  }
  const effective = granted.length === 0 ? DEFAULT_GRANT_SCOPES : granted;
  if (named.some((scope) => !effective.includes(scope))) {
    throw new InvalidScopeError('Requested scope was not granted');
  }
  return named;
}

type ConnectedAssistant = 'claude' | 'chatgpt' | 'loopback' | 'other';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isHostOrSubdomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function assistantForRedirectUri(redirectUri: string): ConnectedAssistant {
  const { hostname } = new URL(redirectUri);
  if (
    isHostOrSubdomain(hostname, 'claude.ai') ||
    isHostOrSubdomain(hostname, 'claude.com')
  ) {
    return 'claude';
  }
  if (
    isHostOrSubdomain(hostname, 'chatgpt.com') ||
    hostname === 'chat.openai.com'
  ) {
    return 'chatgpt';
  }
  if (LOOPBACK_HOSTS.has(hostname)) {
    return 'loopback';
  }
  return 'other';
}

// Tokens expire and are pruned, so this event is the lasting record that an
// account finished connecting an assistant. A failed write must not cost the
// assistant its tokens.
function recordCompletedConnection(grant: StoredAuthorizationCode): void {
  try {
    track('mcp_connection_completed', {
      userId: grant.user_id,
      props: {
        assistant: assistantForRedirectUri(grant.redirect_uri),
        client_id: grant.client_id,
      },
    });
  } catch (error) {
    console.warn('[mcp-oauth] could not record a completed connection', {
      errorClass:
        error instanceof Error ? error.constructor.name : typeof error,
    });
  }
}

function canonicalResource(value: URL): string {
  const url = new URL(value.toString());
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

class KnexClientsStore implements OAuthRegisteredClientsStore {
  constructor(
    private readonly clientRepo: IMcpOAuthClientRepository,
    private readonly metadataResolver: ClientMetadataDocumentResolver
  ) {}

  async getClient(
    clientId: string
  ): Promise<OAuthClientInformationFull | undefined> {
    if (isClientMetadataDocumentId(clientId)) {
      return this.resolveMetadataDocument(clientId);
    }
    if (isCimdStorageId(clientId)) {
      return undefined;
    }
    const stored = await this.clientRepo.findById(clientId);
    if (stored == null) {
      return undefined;
    }
    return {
      client_id: stored.client_id,
      redirect_uris: stored.redirect_uris,
      grant_types: stored.grant_types,
      response_types: stored.response_types,
      scope: stored.scope ?? undefined,
      token_endpoint_auth_method: 'none',
      client_name: stored.client_name ?? undefined,
      client_id_issued_at: stored.client_id_issued_at,
    };
  }

  private async resolveMetadataDocument(
    clientId: string
  ): Promise<OAuthClientInformationFull | undefined> {
    try {
      return await this.metadataResolver.resolve(clientId);
    } catch (error) {
      if (error instanceof ClientMetadataDocumentError) {
        console.warn(
          `[mcp-oauth] rejected client metadata document (${error.reason}): ${error.message}`
        );
        return undefined;
      }
      throw error;
    }
  }

  async registerClient(
    client: Omit<
      OAuthClientInformationFull,
      'client_id' | 'client_id_issued_at'
    >
  ): Promise<OAuthClientInformationFull> {
    assertValidRedirectUris(client.redirect_uris);
    if (Buffer.byteLength(JSON.stringify(client)) > MAX_CLIENT_METADATA_BYTES) {
      throw new InvalidClientMetadataError('Client metadata is too large');
    }
    const clientName =
      client.client_name != null
        ? client.client_name.slice(0, MAX_CLIENT_NAME_LENGTH)
        : null;
    const clientId = generateClientId();
    const issuedAt = Math.floor(Date.now() / 1000);
    const grantTypes = client.grant_types ?? [
      'authorization_code',
      'refresh_token',
    ];
    const responseTypes = client.response_types ?? ['code'];
    await this.clientRepo.create({
      client_id: clientId,
      client_name: clientName,
      redirect_uris: client.redirect_uris,
      grant_types: grantTypes,
      response_types: responseTypes,
      scope: client.scope ?? null,
      token_endpoint_auth_method: 'none',
      metadata: { ...client, token_endpoint_auth_method: 'none' },
      client_id_issued_at: issuedAt,
    });
    return {
      client_id: clientId,
      client_id_issued_at: issuedAt,
      redirect_uris: client.redirect_uris,
      grant_types: grantTypes,
      response_types: responseTypes,
      scope: client.scope ?? undefined,
      token_endpoint_auth_method: 'none',
      client_name: clientName ?? undefined,
    };
  }
}

export class KnexOAuthProvider implements OAuthServerProvider {
  private readonly store: KnexClientsStore;
  private readonly now: () => Date;

  constructor(private readonly deps: McpOAuthDeps) {
    this.store = new KnexClientsStore(
      deps.clientRepo,
      deps.clientMetadataResolver ?? new ClientMetadataDocumentResolver()
    );
    this.now = deps.now ?? (() => new Date());
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    return this.store;
  }

  private async resolveLoggedInUser(res: Response): Promise<{
    id: number;
    sessionToken: string;
  } | null> {
    const cookies = res.req?.cookies as Record<string, unknown> | undefined;
    const token = cookies?.token;
    if (typeof token !== 'string' || token.length === 0) {
      return null;
    }
    const user = await this.deps.authService.getUserFrom(token);
    if (user == null) {
      return null;
    }
    return {
      id: Number(user.id),
      sessionToken: token,
    };
  }

  private redirectToLogin(res: Response): void {
    const req = res.req;
    const originalUrl = req?.originalUrl ?? '';
    const cookies = req?.cookies as Record<string, unknown> | undefined;
    if (
      req != null &&
      cookies?.first_touch == null &&
      trackingAllowedFor(req)
    ) {
      res.cookie('first_touch', JSON.stringify({ landingPath: '/mcp' }), {
        httpOnly: false,
        sameSite: 'lax',
        maxAge: 1000 * 60 * 30,
      });
    }
    // The web login reads `redirect`; the cookie covers the sign-in methods
    // that leave the site (Google, Microsoft, Apple, Notion) and come back
    // without it. Only a GET carries its authorize parameters in the URL, so
    // only a GET can be resumed from it.
    const returnTo =
      req?.method === 'GET' ? asMcpAuthorizeReturn(originalUrl) : undefined;
    if (returnTo == null) {
      res.redirect(this.deps.config.loginPath);
      return;
    }
    rememberMcpLoginReturn(res, returnTo);
    res.redirect(
      `${this.deps.config.loginPath}?redirect=${encodeURIComponent(returnTo)}`
    );
  }

  private redirectWithError(
    params: AuthorizationParams,
    error: string,
    description: string,
    res: Response
  ): void {
    const redirect = new URL(params.redirectUri);
    redirect.searchParams.set('error', error);
    redirect.searchParams.set('error_description', description);
    if (params.state != null) {
      redirect.searchParams.set('state', params.state);
    }
    res.redirect(redirect.toString());
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    if (params.resource != null && !this.isOwnResource(params.resource)) {
      throw new InvalidTargetError('resource does not match this server');
    }
    const user = await this.resolveLoggedInUser(res);
    if (user == null) {
      this.redirectToLogin(res);
      return;
    }
    // Back at authorize signed in: the remembered return has done its job,
    // whichever way the user got here (including a fresh registration).
    if (res.req != null) {
      takeMcpLoginReturn(res.req, res);
    }

    const body = (res.req?.body ?? {}) as Record<string, unknown>;
    const isPost = res.req?.method === 'POST';
    if (isPost && body.consent === 'deny') {
      this.redirectWithError(
        params,
        'access_denied',
        'You denied the request.',
        res
      );
      return;
    }
    const expectedCsrf = computeConsentToken(
      user.sessionToken,
      this.deps.config.consentSecret
    );
    if (
      isPost &&
      body.consent === 'approve' &&
      consentTokenMatches(expectedCsrf, body.csrf)
    ) {
      await this.issueAuthorizationCode(client, params, user.id, res);
      return;
    }

    this.renderConsent(client, params, expectedCsrf, res);
  }

  private renderConsent(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    csrf: string,
    res: Response
  ): void {
    const html = renderConsentPage({
      actionPath: this.deps.config.authorizePath,
      clientName: client.client_name ?? 'An application',
      redirectUri: params.redirectUri,
      clientHost: isClientMetadataDocumentId(client.client_id)
        ? new URL(client.client_id).host
        : undefined,
      scopes: params.scopes ?? [],
      csrf,
      fields: {
        client_id: client.client_id,
        redirect_uri: params.redirectUri,
        response_type: 'code',
        code_challenge: params.codeChallenge,
        code_challenge_method: 'S256',
        scope: (params.scopes ?? []).join(' '),
        state: params.state,
        resource: params.resource?.toString(),
      },
    });
    res.set('Content-Type', 'text/html; charset=utf-8').status(200).send(html);
  }

  private async issueAuthorizationCode(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    userId: number,
    res: Response
  ): Promise<void> {
    const clientId = await this.storedClientIdFor(client);
    const code = generateAuthorizationCode();
    const expiresAt = new Date(
      this.now().getTime() + AUTH_CODE_TTL_SECONDS * 1000
    );
    await this.deps.codeRepo.create({
      code_hash: hashSecret(code),
      client_id: clientId,
      user_id: userId,
      redirect_uri: params.redirectUri,
      code_challenge: params.codeChallenge,
      scopes: params.scopes ?? [],
      resource: params.resource ? canonicalResource(params.resource) : null,
      expires_at: expiresAt,
    });

    const redirect = new URL(params.redirectUri);
    redirect.searchParams.set('code', code);
    if (params.state != null) {
      redirect.searchParams.set('state', params.state);
    }
    res.redirect(redirect.toString());
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    return logUnexpectedTokenFailure('authorization_code', () =>
      this.storedCodeChallenge(client, authorizationCode)
    );
  }

  private async storedCodeChallenge(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const stored = await this.deps.codeRepo.findByHash(
      hashSecret(authorizationCode)
    );
    if (
      stored == null ||
      stored.client_id !== storageClientIdFor(client.client_id)
    ) {
      throw new InvalidGrantError('Invalid authorization code');
    }
    return stored.code_challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    return logUnexpectedTokenFailure('authorization_code', () =>
      this.redeemAuthorizationCode(
        client,
        authorizationCode,
        redirectUri,
        resource
      )
    );
  }

  private async redeemAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    const codeHash = hashSecret(authorizationCode);
    const stored = await this.deps.codeRepo.findByHash(codeHash);
    if (
      stored == null ||
      stored.client_id !== storageClientIdFor(client.client_id)
    ) {
      throw new InvalidGrantError('Invalid authorization code');
    }
    const familyId = familyIdForAuthorizationCode(codeHash);
    if (stored.consumed_at != null) {
      await this.revokeTokensOfReplayedCode(stored.user_id, familyId);
    }
    if (stored.expires_at.getTime() <= this.now().getTime()) {
      throw new InvalidGrantError('Authorization code expired');
    }
    if (redirectUri == null || redirectUri !== stored.redirect_uri) {
      throw new InvalidGrantError('redirect_uri mismatch');
    }
    this.assertResourceMatches(stored.resource, resource);

    const minted = this.newTokenPair(
      stored.client_id,
      stored.user_id,
      stored.scopes,
      familyId
    );
    const issued = await this.deps.tokenRepo.redeemAuthorizationCode(
      stored.id,
      minted.rows,
      this.now()
    );
    if (!issued) {
      console.warn('[mcp-oauth] grant lost a concurrent claim', {
        grantType: 'authorization_code',
      });
      await this.revokeTokensOfReplayedCode(stored.user_id, familyId);
    }
    recordCompletedConnection(stored);
    return minted.tokens;
  }

  // RFC 6749 section 4.1.2: a code used twice means two parties may hold it,
  // so the tokens issued from it, and every pair rotated from those, are
  // revoked. The SDK checks the PKCE verifier first, so only a holder of both
  // the code and its verifier gets here. A code consumed by a revocation
  // issued no tokens, and its family matches none. The losing side of two
  // simultaneous exchanges revokes too: its claim fails only after the
  // winner's tokens commit. The replay check runs before the expiry check on
  // purpose, so a replay of an expired code still revokes.
  private async revokeTokensOfReplayedCode(
    userId: number,
    familyId: string
  ): Promise<never> {
    const revokedTokens = await this.deps.tokenRepo.revokeExactFamily(
      userId,
      familyId
    );
    console.warn('[mcp-oauth] authorization code presented again', {
      grantType: 'authorization_code',
      revokedTokens,
    });
    throw new InvalidGrantError('Authorization code already used');
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    return logUnexpectedTokenFailure('refresh_token', () =>
      this.redeemRefreshToken(client, refreshToken, scopes, resource)
    );
  }

  private async redeemRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const stored = await this.deps.tokenRepo.findRefreshTokenByHash(
      hashSecret(refreshToken)
    );
    if (
      stored == null ||
      stored.client_id !== storageClientIdFor(client.client_id)
    ) {
      throw new InvalidGrantError('Invalid refresh token');
    }
    if (stored.revoked_at != null) {
      await this.answerRevokedRefreshToken(stored, stored.revoked_at);
    }
    if (stored.expires_at.getTime() <= this.now().getTime()) {
      throw new InvalidGrantError('Refresh token expired');
    }
    this.assertResourceMatches(stored.resource, resource);

    const nextScopes = grantedScopesFor(stored.scopes, scopes);
    const minted = this.newTokenPair(
      stored.client_id,
      stored.user_id,
      nextScopes,
      stored.family_id
    );
    const issued = await this.deps.tokenRepo.rotateRefreshToken(
      hashSecret(refreshToken),
      minted.rows,
      this.now()
    );
    if (!issued) {
      console.warn('[mcp-oauth] grant lost a concurrent claim', {
        grantType: 'refresh_token',
      });
      throw new InvalidGrantError('Refresh token revoked');
    }
    return minted.tokens;
  }

  // RFC 9700 section 4.14.2: a rotated refresh token coming back means two
  // parties hold it, so the grant is revoked. A retry or a parallel refresh
  // from the same client lands within the grace window and is only refused,
  // which leaves the pair the first request received working. The grant is the
  // token's family, every pair issued from one authorization code. A token
  // with no family was issued before families existed, or rotated by a build
  // that did not carry them, so its user and client stand in; a family's
  // revocation also takes that client's familyless tokens, which may descend
  // from it.
  private async answerRevokedRefreshToken(
    stored: StoredToken,
    revokedAt: Date
  ): Promise<never> {
    const sinceRevocationMs = this.now().getTime() - revokedAt.getTime();
    if (sinceRevocationMs < REFRESH_TOKEN_REUSE_GRACE_SECONDS * 1000) {
      console.info('[mcp-oauth] revoked refresh token presented again', {
        grantType: 'refresh_token',
        withinGrace: true,
      });
    } else if (stored.family_id == null) {
      await this.deps.tokenRepo.revokeAllForUserClient(
        stored.user_id,
        stored.client_id
      );
      console.warn(
        '[mcp-oauth] revoked refresh token presented again; revoked the grant',
        { grantType: 'refresh_token', revoked: 'user_client' }
      );
    } else {
      await this.deps.tokenRepo.revokeFamily(
        stored.user_id,
        stored.client_id,
        stored.family_id
      );
      console.warn(
        '[mcp-oauth] revoked refresh token presented again; revoked the grant',
        { grantType: 'refresh_token', revoked: 'family' }
      );
    }
    throw new InvalidGrantError('Refresh token revoked');
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const stored = await this.deps.tokenRepo.findAccessTokenByHash(
      hashSecret(token)
    );
    if (stored == null) {
      throw new InvalidTokenError('Invalid access token');
    }
    if (stored.revoked_at != null) {
      throw new InvalidTokenError('Access token revoked');
    }
    const expiresAtMs = stored.expires_at.getTime();
    if (expiresAtMs <= this.now().getTime()) {
      throw new InvalidTokenError('Access token expired');
    }

    const user = await this.deps.usersRepo.getById(String(stored.user_id));
    if (user == null) {
      throw new InvalidTokenError('Access token owner no longer exists');
    }

    return {
      token,
      clientId: stored.client_id,
      scopes: stored.scopes,
      expiresAt: Math.floor(expiresAtMs / 1000),
      resource: new URL(this.deps.config.resourceUrl.toString()),
      extra: { owner: user.id, email: user.email, userId: stored.user_id },
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest
  ): Promise<void> {
    const tokenHash = hashSecret(request.token);
    const clientId = storageClientIdFor(client.client_id);
    const access = await this.deps.tokenRepo.findAccessTokenByHash(tokenHash);
    if (access != null && access.client_id === clientId) {
      await this.deps.tokenRepo.revokeAccessTokenByHash(tokenHash);
      return;
    }
    const refresh = await this.deps.tokenRepo.findRefreshTokenByHash(tokenHash);
    if (refresh != null && refresh.client_id === clientId) {
      await this.deps.tokenRepo.revokeRefreshTokenByHash(tokenHash);
    }
  }

  // CIMD clients have no registration row, but the code and token tables
  // reference mcp_oauth_clients. Upsert one row per metadata document URL
  // (not per connection) under its storage id before the first code is
  // written; later authorizations refresh its name and redirect URIs.
  private async storedClientIdFor(
    client: OAuthClientInformationFull
  ): Promise<string> {
    const clientId = storageClientIdFor(client.client_id);
    if (clientId === client.client_id) {
      return clientId;
    }
    await this.deps.clientRepo.upsert({
      client_id: clientId,
      client_name: client.client_name ?? null,
      redirect_uris: client.redirect_uris,
      grant_types: client.grant_types ?? [
        'authorization_code',
        'refresh_token',
      ],
      response_types: client.response_types ?? ['code'],
      scope: client.scope ?? null,
      token_endpoint_auth_method: 'none',
      metadata: { client_id_metadata_document: client.client_id },
      client_id_issued_at: Math.floor(this.now().getTime() / 1000),
    });
    return clientId;
  }

  private isOwnResource(resource: URL): boolean {
    return (
      canonicalResource(resource) ===
      canonicalResource(this.deps.config.resourceUrl)
    );
  }

  private assertResourceMatches(
    storedResource: string | null,
    requested?: URL
  ): void {
    const expected = canonicalResource(this.deps.config.resourceUrl);
    if (storedResource != null && storedResource !== expected) {
      throw new InvalidTargetError('resource does not match this server');
    }
    if (requested != null && !this.isOwnResource(requested)) {
      throw new InvalidTargetError('resource does not match this server');
    }
  }

  private newTokenPair(
    clientId: string,
    userId: number,
    scopes: string[],
    familyId: string | null
  ): { rows: NewTokenPair; tokens: OAuthTokens } {
    const accessToken = generateAccessToken();
    const refreshToken = generateRefreshToken();
    const nowMs = this.now().getTime();
    const shared = {
      client_id: clientId,
      user_id: userId,
      scopes,
      resource: canonicalResource(this.deps.config.resourceUrl),
      family_id: familyId,
    };
    return {
      rows: {
        access: {
          ...shared,
          token_hash: hashSecret(accessToken),
          expires_at: new Date(nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000),
        },
        refresh: {
          ...shared,
          token_hash: hashSecret(refreshToken),
          expires_at: new Date(nowMs + REFRESH_TOKEN_TTL_SECONDS * 1000),
        },
      },
      tokens: {
        access_token: accessToken,
        token_type: 'bearer',
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refreshToken,
        scope: scopes.join(' '),
      },
    };
  }
}

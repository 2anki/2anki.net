import { vi, type Mock } from 'vitest';
import type express from 'express';

process.env.THE_HASHING_SECRET = 'test-secret-for-jest';

const STORED_HASH = 'stored-hash-value';
const TYPED_SECRET = 'typed-secret';

const usersRepoMock = {
  getById: vi.fn(),
  getByEmail: vi.fn(),
  applyEmailChange: vi.fn(),
  currentPasswordOf: vi.fn(),
};
const oauthRepoMock = { hasIdentityForUser: vi.fn() };
const tokenRepoMock = {
  insert: vi.fn().mockResolvedValue({ id: 1 }),
  findByTokenHash: vi.fn(),
  findLivePendingByUser: vi.fn(),
  expireLivePendingByUser: vi.fn(),
  countRecentByUser: vi.fn().mockResolvedValue(0),
};

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));
vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn(function () {
    return usersRepoMock;
  }),
}));
vi.mock('../data_layer/OauthIdentitiesRepository', () => ({
  __esModule: true,
  default: vi.fn(function () {
    return oauthRepoMock;
  }),
}));
vi.mock('../data_layer/EmailChangeTokenRepository', () => ({
  __esModule: true,
  default: vi.fn(function () {
    return tokenRepoMock;
  }),
}));

import UsersController from './UsersControllers';
import hmacToken from '../lib/misc/hmacToken';
import { clearSessionCookieOptions } from '../shared/session';
import type AuthenticationService from '../services/AuthenticationService';
import type UsersService from '../services/UsersService';
import type { IEmailService } from '../services/EmailService/EmailService';

const CURRENT_USER = {
  id: 7,
  email: 'old@example.com',
  password: STORED_HASH,
};

const emailService = {
  sendEmailChangeConfirmationEmail: vi.fn().mockResolvedValue(undefined),
  sendEmailChangeNotificationEmail: vi.fn().mockResolvedValue(undefined),
} as unknown as IEmailService;

const buildController = (
  authOverrides: Partial<AuthenticationService> = {}
) => {
  const authService = {
    comparePasswordYielding: vi.fn().mockResolvedValue(true),
    logOutEverywhere: vi.fn().mockResolvedValue(1),
    ...authOverrides,
  } as unknown as AuthenticationService;
  const controller = new UsersController(
    {} as unknown as UsersService,
    authService,
    {} as ReturnType<typeof import('../data_layer').getDatabase>,
    null,
    emailService
  );
  return { controller, authService };
};

const buildRes = (owner?: number) => {
  const res = {
    locals: owner == null ? {} : { owner },
  } as unknown as express.Response & {
    status: Mock;
    json: Mock;
    clearCookie: Mock;
  };
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  res.clearCookie = vi.fn().mockReturnValue(res);
  return res;
};

const asReq = (body: Record<string, unknown>) =>
  ({ body }) as unknown as express.Request;

beforeEach(() => {
  vi.clearAllMocks();
  usersRepoMock.getById.mockResolvedValue(CURRENT_USER);
  usersRepoMock.getByEmail.mockResolvedValue(undefined);
  usersRepoMock.currentPasswordOf.mockResolvedValue(STORED_HASH);
  usersRepoMock.applyEmailChange.mockResolvedValue({ ok: true });
  oauthRepoMock.hasIdentityForUser.mockResolvedValue(false);
  tokenRepoMock.countRecentByUser.mockResolvedValue(0);
});

describe('UsersController.requestEmailChange', () => {
  it('rejects an unauthenticated caller', async () => {
    const { controller } = buildController();
    const res = buildRes();
    await controller.requestEmailChange(
      asReq({ new_email: 'new@example.com', password: TYPED_SECRET }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('sends the confirmation and returns 200 on success', async () => {
    const { controller } = buildController();
    const res = buildRes(7);
    await controller.requestEmailChange(
      asReq({ new_email: 'new@example.com', password: TYPED_SECRET }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(emailService.sendEmailChangeConfirmationEmail).toHaveBeenCalledWith(
      'new@example.com',
      expect.stringContaining('/account/email-change?token=')
    );
  });

  it('returns 401 on a wrong password for a password account', async () => {
    const { controller } = buildController({
      comparePasswordYielding: vi.fn().mockResolvedValue(false),
    } as Partial<AuthenticationService>);
    const res = buildRes(7);
    await controller.requestEmailChange(
      asReq({ new_email: 'new@example.com', password: TYPED_SECRET }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('returns 403 set_password_first for an OAuth-only account', async () => {
    oauthRepoMock.hasIdentityForUser.mockResolvedValue(true);
    const { controller } = buildController({
      comparePasswordYielding: vi.fn().mockResolvedValue(false),
    } as Partial<AuthenticationService>);
    const res = buildRes(7);
    await controller.requestEmailChange(
      asReq({ new_email: 'new@example.com', password: TYPED_SECRET }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'set_password_first' })
    );
  });

  it('answers 200 when the email is already used, indistinguishable from success', async () => {
    usersRepoMock.getByEmail.mockResolvedValue({ id: 99 });
    const { controller } = buildController();
    const res = buildRes(7);
    await controller.requestEmailChange(
      asReq({ new_email: 'new@example.com', password: TYPED_SECRET }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 for a malformed email', async () => {
    const { controller } = buildController();
    const res = buildRes(7);
    await controller.requestEmailChange(
      asReq({ new_email: 'nope', password: TYPED_SECRET }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('UsersController.confirmEmailChange', () => {
  const liveToken = () => ({
    id: 1,
    user_id: 7,
    new_email: 'new@example.com',
    token_hash: hmacToken('good-token'),
    expires_at: new Date(Date.now() + 30 * 60 * 1000),
    consumed_at: null,
    created_at: new Date(),
  });

  it('returns 400 when the token is missing', async () => {
    const { controller } = buildController();
    const res = buildRes();
    await controller.confirmEmailChange(asReq({}), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('applies the change, clears the cookie and returns 200', async () => {
    tokenRepoMock.findByTokenHash.mockResolvedValue(liveToken());
    const { controller, authService } = buildController();
    const res = buildRes();
    await controller.confirmEmailChange(asReq({ token: 'good-token' }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.clearCookie).toHaveBeenCalledWith(
      'token',
      clearSessionCookieOptions()
    );
    expect(authService.logOutEverywhere).toHaveBeenCalledWith(7);
  });

  it('returns 409 when another account already holds the email', async () => {
    tokenRepoMock.findByTokenHash.mockResolvedValue(liveToken());
    usersRepoMock.getByEmail.mockResolvedValue({ id: 42 });
    const { controller } = buildController();
    const res = buildRes();
    await controller.confirmEmailChange(asReq({ token: 'good-token' }), res);
    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('returns 400 for an unknown token', async () => {
    tokenRepoMock.findByTokenHash.mockResolvedValue(null);
    const { controller } = buildController();
    const res = buildRes();
    await controller.confirmEmailChange(asReq({ token: 'ghost' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('UsersController.cancelEmailChange', () => {
  it('rejects an unauthenticated caller', async () => {
    const { controller } = buildController();
    const res = buildRes();
    await controller.cancelEmailChange(asReq({}), res);
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it('reports a cancelled pending change', async () => {
    tokenRepoMock.expireLivePendingByUser.mockResolvedValue(1);
    const { controller } = buildController();
    const res = buildRes(7);
    await controller.cancelEmailChange(asReq({}), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ cancelled: true });
  });
});

import { Request, Response, NextFunction } from 'express';
import type { Knex } from 'knex';
import AuthenticationService from '../../services/AuthenticationService';
import TokenRepository from '../../data_layer/TokenRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { getDatabase } from '../../data_layer';
import { configureUserLocal } from './configureUserLocal';
import { errorName } from '../../lib/log/errorName';

export const sessionAuthService = (): AuthenticationService => {
  const database = getDatabase();
  return new AuthenticationService(
    new TokenRepository(database),
    new UsersRepository(database)
  );
};

export const makeOptionalAuthMiddleware = (
  authService: AuthenticationService
) => {
  return async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    const token = req.cookies?.token;
    if (token) {
      const user = await authService.getUserFrom(token);
      if (user) {
        res.locals.owner = user.owner;
        res.locals.email = user.email;
      }
    }
    next();
  };
};

export const optionalAuthMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const database = getDatabase();
  const authService = new AuthenticationService(
    new TokenRepository(database),
    new UsersRepository(database)
  );
  return makeOptionalAuthMiddleware(authService)(req, res, next);
};

// Like optionalAuthMiddleware, and also reads the plan (patreon, subscriber,
// pass) into res.locals, so isPaying works on a route that does not require an
// account. It costs the subscription and pass reads, so use it only where the
// plan decides the answer.
export const makeOptionalAccountLocalsMiddleware = (
  authService: AuthenticationService,
  database: Knex,
  userPassRepo?: Parameters<typeof configureUserLocal>[7]
) => {
  return async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      await configureUserLocal(
        req,
        res,
        authService,
        database,
        undefined,
        undefined,
        undefined,
        userPassRepo
      );
    } catch (error) {
      // Without the plan the account might be paying, so the request goes on
      // unattributed rather than failing or being treated as free.
      console.warn('[account-locals] plan read failed', {
        name: errorName(error),
      });
      delete res.locals.owner;
      delete res.locals.email;
    }
    next();
  };
};

export const optionalAccountLocalsMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> =>
  makeOptionalAccountLocalsMiddleware(sessionAuthService(), getDatabase())(
    req,
    res,
    next
  );

// A download only reads the session to tag deck_downloaded with the user, so
// a failed lookup must not fail the download. Routes that gate on the owner
// (checkout's duplicate-purchase guard) keep optionalAuthMiddleware, where a
// failed lookup is an error rather than a signed-out request (#5057).
export const makeDownloadIdentityMiddleware = (
  authService: AuthenticationService
) => {
  const resolveOwner = makeOptionalAuthMiddleware(authService);
  return async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      await resolveOwner(req, res, () => undefined);
    } catch (error) {
      console.warn('[download-identity] session lookup failed', {
        errorClass:
          error instanceof Error ? error.constructor.name : typeof error,
      });
    }
    next();
  };
};

export const downloadIdentityMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const database = getDatabase();
  const authService = new AuthenticationService(
    new TokenRepository(database),
    new UsersRepository(database)
  );
  return makeDownloadIdentityMiddleware(authService)(req, res, next);
};

import type { NextFunction, Request, Response } from 'express';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireUuidParam(name: string, notFound: () => Error) {
  return function rejectNonUuid(
    req: Request,
    _res: Response,
    next: NextFunction
  ) {
    const value: unknown = req.params[name];
    if (typeof value === 'string' && UUID_PATTERN.test(value)) {
      req.params[name] = value.toLowerCase();
      next();
      return;
    }
    next(notFound());
  };
}

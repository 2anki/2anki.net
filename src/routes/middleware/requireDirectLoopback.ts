import type express from 'express';

import { isDirectLoopbackRequest } from '../../lib/http/isDirectLoopbackRequest';

export function requireDirectLoopback(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  if (isDirectLoopbackRequest(req)) {
    next();
    return;
  }
  res.status(404).json({ message: 'Not found' });
}

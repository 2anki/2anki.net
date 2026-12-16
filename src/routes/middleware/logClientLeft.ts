import type { NextFunction, Request, Response } from 'express';

export const CLIENT_LEFT_LOG = '[apkg] client left before the answer';

type ClientLeftPhase = 'upload' | 'processing' | 'response';

function phaseWhenLeft(req: Request, res: Response): ClientLeftPhase {
  if (res.headersSent) return 'response';
  if (req.complete) return 'processing';
  return 'upload';
}

function declaredBytes(req: Request): number | null {
  const header = req.headers['content-length'];
  if (header == null || !/^\d+$/.test(header)) return null;
  return Number(header);
}

// Access logs show "-" when a connection closes before any answer, without
// saying how long it ran or how far the upload got. This records both, and
// never the file, so a client leaving can be told apart from a stall.
export function logClientLeft(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const startedAt = performance.now();
  const bytesReadAtStart = req.socket.bytesRead;
  res.once('close', () => {
    if (res.writableFinished) return;
    console.warn(CLIENT_LEFT_LOG, {
      route: `${req.baseUrl}${req.route?.path ?? req.path}`,
      phase: phaseWhenLeft(req, res),
      elapsedMs: Math.round(performance.now() - startedAt),
      declaredBytes: declaredBytes(req),
      bytesReceived: req.socket.bytesRead - bytesReadAtStart,
    });
  });
  next();
}

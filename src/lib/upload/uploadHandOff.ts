import type express from 'express';

const handedOffResponses = new WeakSet<express.Response>();

export function markUploadsHandedOff(res: express.Response): void {
  handedOffResponses.add(res);
}

export function uploadsHandedOff(res: express.Response): boolean {
  return handedOffResponses.has(res);
}

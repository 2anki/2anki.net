import { Request, Response } from 'express';

import type { HeardAboutUseCases } from '../usecases/heardAbout/createHeardAboutUseCases';
import {
  HEARD_ABOUT_DETAIL_MAX,
  isHeardAboutSource,
} from '../usecases/heardAbout/heardAboutSources';

interface HeardAboutAskResponse {
  ask: boolean;
}

function readDetail(body: unknown): string | null {
  const detail = (body as { detail?: unknown } | undefined)?.detail;
  if (typeof detail !== 'string') return null;
  const trimmed = detail.trim();
  if (trimmed.length === 0 || trimmed.length > HEARD_ABOUT_DETAIL_MAX) {
    return null;
  }
  return trimmed;
}

export class HeardAboutController {
  constructor(private readonly useCases: HeardAboutUseCases) {}

  async getAsk(_req: Request, res: Response) {
    const ask = await this.useCases.getAsk.execute(Number(res.locals.owner));
    const body: HeardAboutAskResponse = { ask };
    return res.status(200).json(body);
  }

  async answer(req: Request, res: Response) {
    const source = (req.body as { source?: unknown } | undefined)?.source;
    if (source !== null && !isHeardAboutSource(source)) {
      return res
        .status(400)
        .json({ message: 'Pick one of the listed answers' });
    }
    await this.useCases.answer.execute(Number(res.locals.owner), source);
    return res.status(204).end();
  }

  async addDetail(req: Request, res: Response) {
    const detail = readDetail(req.body);
    if (detail == null) {
      return res.status(400).json({
        message: `Write up to ${HEARD_ABOUT_DETAIL_MAX} characters`,
      });
    }
    await this.useCases.addDetail.execute(Number(res.locals.owner), detail);
    return res.status(204).end();
  }
}

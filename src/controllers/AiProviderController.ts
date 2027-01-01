import type { Request, Response } from 'express';

import {
  AiProviderNotOfferedError,
  type AiProviderChoice,
  type SetAiProviderUseCase,
} from '../usecases/aiProvider/AiProviderUseCases';

interface AiProviderResponse {
  offered: string[];
  chosen: string | null;
}

function toResponse(choice: AiProviderChoice): AiProviderResponse {
  return { offered: [...choice.offered], chosen: choice.chosen };
}

export class AiProviderController {
  constructor(private readonly setChoice: SetAiProviderUseCase) {}

  async setAiProvider(req: Request, res: Response) {
    const requested = (req.body as { provider?: unknown } | undefined)
      ?.provider;
    try {
      const choice = await this.setChoice.execute(
        Number(res.locals.owner),
        requested
      );
      return res.status(200).json(toResponse(choice));
    } catch (error) {
      if (error instanceof AiProviderNotOfferedError) {
        return res
          .status(error.status)
          .json({ code: error.code, message: error.message });
      }
      throw error;
    }
  }
}

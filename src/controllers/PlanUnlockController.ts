import { Request, Response } from 'express';

import type { AddressProofMethod } from '../lib/auth/addressProofMethods';
import type { GetPlanUnlockUseCase } from '../usecases/users/GetPlanUnlockUseCase';

type PlanUnlockResponse =
  | { locked: false }
  | { locked: true; email: string; methods: AddressProofMethod[] };

export class PlanUnlockController {
  constructor(private readonly getPlanUnlock: GetPlanUnlockUseCase) {}

  async get(_req: Request, res: Response) {
    const owner = res.locals.owner;
    if (owner == null) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    const state = await this.getPlanUnlock.execute(Number(owner));
    if (!state.locked) {
      const body: PlanUnlockResponse = { locked: false };
      return res.status(200).json(body);
    }
    console.info('plan_unlock.offered', { methods: state.methods });
    const body: PlanUnlockResponse = {
      locked: true,
      email: state.email,
      methods: [...state.methods],
    };
    return res.status(200).json(body);
  }
}

import { vi } from 'vitest';
import { Request, Response } from 'express';

import { PlanUnlockController } from './PlanUnlockController';
import {
  GetPlanUnlockUseCase,
  PlanUnlockState,
} from '../usecases/users/GetPlanUnlockUseCase';

const ADDRESS = 'payer@example.com';

function buildResponse(owner: number | undefined) {
  return {
    locals: { owner },
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

function controllerAnswering(state: PlanUnlockState) {
  const execute = vi.fn(async () => state);
  const useCase = { execute } as unknown as GetPlanUnlockUseCase;
  return { controller: new PlanUnlockController(useCase), execute };
}

describe('PlanUnlockController.get', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers a locked-out caller with only its own address and the ways to prove it', async () => {
    const { controller } = controllerAnswering({
      locked: true,
      email: ADDRESS,
      methods: ['email', 'apple'],
    });
    const res = buildResponse(7);

    await controller.get({} as Request, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      locked: true,
      email: ADDRESS,
      methods: ['email', 'apple'],
    });
  });

  it('answers a caller that is not locked out with nothing else', async () => {
    const { controller } = controllerAnswering({ locked: false });
    const res = buildResponse(7);

    await controller.get({} as Request, res);

    expect(res.json).toHaveBeenCalledWith({ locked: false });
  });

  it('reads the signed-in owner and ignores any address the request names', async () => {
    const { controller, execute } = controllerAnswering({ locked: false });
    const res = buildResponse(7);

    await controller.get(
      {
        query: { email: 'someone-else@example.com' },
        body: { email: 'someone-else@example.com' },
      } as unknown as Request,
      res
    );

    expect(execute).toHaveBeenCalledWith(7);
  });

  it('refuses a request with no signed-in owner', async () => {
    const { controller, execute } = controllerAnswering({ locked: false });
    const res = buildResponse(undefined);

    await controller.get({} as Request, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(execute).not.toHaveBeenCalled();
  });

  it('logs a locked-out answer without the address', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { controller } = controllerAnswering({
      locked: true,
      email: ADDRESS,
      methods: ['email'],
    });

    await controller.get({} as Request, buildResponse(7));

    expect(info).toHaveBeenCalledWith('plan_unlock.offered', {
      methods: ['email'],
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain(ADDRESS);
  });
});

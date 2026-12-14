import { vi, type Mock } from 'vitest';
import express from 'express';

import OpsController from './OpsController';
import { GetOpsMetricsUseCase } from '../usecases/ops/GetOpsMetricsUseCase';
import { GetBusinessMetricsUseCase } from '../usecases/ops/GetBusinessMetricsUseCase';
import { GetReturnRateMetricsUseCase } from '../usecases/ops/GetReturnRateMetricsUseCase';
import { DeleteInactiveUsersUseCase } from '../usecases/ops/DeleteInactiveUsersUseCase';
import { GetLandingPageYieldUseCase } from '../usecases/ops/GetLandingPageYieldUseCase';
import { GetCustomerSignalsUseCase } from '../usecases/ops/GetCustomerSignalsUseCase';
import { GetPassUnlockMonitorUseCase } from '../usecases/ops/GetPassUnlockMonitorUseCase';
import { GetCancelFunnelUseCase } from '../usecases/ops/GetCancelFunnelUseCase';
import { GrantUnclaimedPassUseCase } from '../usecases/passes/GrantUnclaimedPassUseCase';
import { SetBlockIdIdentityUseCase } from '../usecases/ops/SetBlockIdIdentityUseCase';
import { ChangeUserEmailUseCase } from '../usecases/ops/ChangeUserEmailUseCase';

const buildRes = () => {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  return {
    json,
    status,
    end: vi.fn(),
    set: vi.fn(),
  } as unknown as express.Response & {
    json: Mock;
    status: Mock;
    set: Mock;
  };
};

describe('OpsController.getMetrics', () => {
  it('passes the query window down to the use case and returns its result', async () => {
    const fakeMetrics = { window: '24h' };
    const useCase = {
      execute: vi.fn().mockResolvedValue(fakeMetrics),
    } as unknown as GetOpsMetricsUseCase;
    const controller = new OpsController(useCase);
    const req = { query: { window: '24h' } } as unknown as express.Request;
    const res = buildRes();

    await controller.getMetrics(req, res);

    expect(useCase.execute as Mock).toHaveBeenCalledWith('24h');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(fakeMetrics);
  });

  it('responds 500 when the use case throws', async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new Error('boom')),
    } as unknown as GetOpsMetricsUseCase;
    const controller = new OpsController(useCase);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await controller.getMetrics(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
    errSpy.mockRestore();
  });
});

describe('OpsController.getBusinessMetrics', () => {
  it('returns the use case result with status 200', async () => {
    const fake = { mrr_usd: 4820 };
    const opsUseCase = {} as unknown as GetOpsMetricsUseCase;
    const businessUseCase = {
      execute: vi.fn().mockResolvedValue(fake),
    } as unknown as GetBusinessMetricsUseCase;
    const controller = new OpsController(opsUseCase, businessUseCase);
    const req = {} as unknown as express.Request;
    const res = buildRes();

    await controller.getBusinessMetrics(req, res);

    expect(businessUseCase.execute as Mock).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(fake);
  });

  it('responds 500 when the use case throws', async () => {
    const opsUseCase = {} as unknown as GetOpsMetricsUseCase;
    const businessUseCase = {
      execute: vi.fn().mockRejectedValue(new Error('stripe down')),
    } as unknown as GetBusinessMetricsUseCase;
    const controller = new OpsController(opsUseCase, businessUseCase);
    const req = {} as unknown as express.Request;
    const res = buildRes();
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await controller.getBusinessMetrics(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
    errSpy.mockRestore();
  });
});

describe('OpsController.getReturnRateMetrics', () => {
  it('returns 500 when the use case is not configured', async () => {
    const opsUseCase = {} as unknown as GetOpsMetricsUseCase;
    const controller = new OpsController(opsUseCase);
    const req = {} as unknown as express.Request;
    const res = buildRes();

    await controller.getReturnRateMetrics(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
  });

  it('returns 200 with the use case result', async () => {
    const fakeResult = {
      overall: { '7d': 21, '14d': 34, '30d': 48 },
      by_source_type: [
        {
          source_type: 'page',
          cohort_size: 100,
          returned_7d: 21,
          returned_14d: 34,
          returned_30d: 48,
          return_rate_7d_pct: 21,
          return_rate_14d_pct: 34,
          return_rate_30d_pct: 48,
        },
      ],
      as_of: '2026-05-25T00:00:00.000Z',
    };
    const opsUseCase = {} as unknown as GetOpsMetricsUseCase;
    const returnRateUseCase = {
      execute: vi.fn().mockResolvedValue(fakeResult),
    } as unknown as GetReturnRateMetricsUseCase;
    const controller = new OpsController(
      opsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      returnRateUseCase
    );
    const req = {} as unknown as express.Request;
    const res = buildRes();

    await controller.getReturnRateMetrics(req, res);

    expect(returnRateUseCase.execute as Mock).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(fakeResult);
  });

  it('responds 500 when the use case throws', async () => {
    const opsUseCase = {} as unknown as GetOpsMetricsUseCase;
    const returnRateUseCase = {
      execute: vi.fn().mockRejectedValue(new Error('db down')),
    } as unknown as GetReturnRateMetricsUseCase;
    const controller = new OpsController(
      opsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      returnRateUseCase
    );
    const req = {} as unknown as express.Request;
    const res = buildRes();
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await controller.getReturnRateMetrics(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
    errSpy.mockRestore();
  });
});

describe('OpsController.getLandingPageYield', () => {
  const buildController = (useCase?: GetLandingPageYieldUseCase) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      useCase
    );

  it('passes the window down and returns the payload', async () => {
    const payload = {
      pages: [
        {
          origin: '/pdf-to-anki',
          signups: 200,
          subscription_conversions: 30,
          pass_conversions: 10,
          paid_conversion_rate_pct: 18,
        },
      ],
      since: '2026-06-01T00:00:00.000Z',
      as_of: '2026-07-01T00:00:00.000Z',
    };
    const useCase = {
      execute: vi.fn().mockResolvedValue(payload),
    } as unknown as GetLandingPageYieldUseCase;
    const controller = buildController(useCase);
    const req = { query: { window: '60d' } } as unknown as express.Request;
    const res = buildRes();

    await controller.getLandingPageYield(req, res);

    expect(useCase.execute as Mock).toHaveBeenCalledWith('60d');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(payload);
  });

  it('responds 503 when the use case is not configured', async () => {
    const controller = buildController(undefined);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();

    await controller.getLandingPageYield(req, res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
  });

  it('responds 500 when the use case throws', async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new Error('db down')),
    } as unknown as GetLandingPageYieldUseCase;
    const controller = buildController(useCase);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await controller.getLandingPageYield(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
    errSpy.mockRestore();
  });
});

describe('OpsController.getCustomerSignals', () => {
  const buildController = (useCase?: GetCustomerSignalsUseCase) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      useCase
    );

  it('passes the window down and returns the payload', async () => {
    const payload = {
      signals: [
        {
          source: 'failed_conversion',
          label: 'Notion export unreadable',
          count: 12,
          bucket: 'pain-killer',
        },
      ],
      since: '2026-06-01T00:00:00.000Z',
      as_of: '2026-07-01T00:00:00.000Z',
    };
    const useCase = {
      execute: vi.fn().mockResolvedValue(payload),
    } as unknown as GetCustomerSignalsUseCase;
    const controller = buildController(useCase);
    const req = { query: { window: '7d' } } as unknown as express.Request;
    const res = buildRes();

    await controller.getCustomerSignals(req, res);

    expect(useCase.execute as Mock).toHaveBeenCalledWith('7d');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(payload);
  });

  it('responds 503 when the use case is not configured', async () => {
    const controller = buildController(undefined);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();

    await controller.getCustomerSignals(req, res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
  });

  it('responds 500 when the use case throws', async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new Error('db down')),
    } as unknown as GetCustomerSignalsUseCase;
    const controller = buildController(useCase);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await controller.getCustomerSignals(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
    errSpy.mockRestore();
  });
});

describe('OpsController.getPassUnlockMonitor', () => {
  const buildController = (useCase?: GetPassUnlockMonitorUseCase) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      useCase
    );

  it('passes the window down and returns the payload', async () => {
    const payload = {
      window_since: '2026-07-07T00:00:00.000Z',
      as_of: '2026-07-14T00:00:00.000Z',
      grace_minutes: 15,
      checked: 3,
      granted: 2,
      missing: 1,
      pending: 0,
      missingPayments: [
        {
          sessionId: 'cs_1',
          paymentIntentId: 'pi_1',
          kind: '24h',
          anonymous: false,
          createdAt: '2026-07-10T00:00:00.000Z',
          amountTotal: 199,
          currency: 'usd',
        },
      ],
    };
    const useCase = {
      execute: vi.fn().mockResolvedValue(payload),
    } as unknown as GetPassUnlockMonitorUseCase;
    const controller = buildController(useCase);
    const req = { query: { window: '30d' } } as unknown as express.Request;
    const res = buildRes();

    await controller.getPassUnlockMonitor(req, res);

    expect(useCase.execute as Mock).toHaveBeenCalledWith('30d');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(payload);
  });

  it('responds 503 when the use case is not configured', async () => {
    const controller = buildController(undefined);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();

    await controller.getPassUnlockMonitor(req, res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
  });

  it('responds 500 when the use case throws', async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new Error('stripe down')),
    } as unknown as GetPassUnlockMonitorUseCase;
    const controller = buildController(useCase);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await controller.getPassUnlockMonitor(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
    errSpy.mockRestore();
  });
});

describe('OpsController.deleteInactiveUsers', () => {
  const buildController = (useCase: DeleteInactiveUsersUseCase) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      useCase
    );

  it('defaults to a dry run when dryRun is not specified', async () => {
    const useCase = {
      execute: vi.fn().mockResolvedValue({ count: 5, dryRun: true }),
    } as unknown as DeleteInactiveUsersUseCase;
    const controller = buildController(useCase);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();

    await controller.deleteInactiveUsers(req, res);

    expect(useCase.execute as Mock).toHaveBeenCalledWith(true);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ count: 5, dryRun: true });
  });

  it('deletes for real only when dryRun=false is passed', async () => {
    const useCase = {
      execute: vi.fn().mockResolvedValue({ count: 3, dryRun: false }),
    } as unknown as DeleteInactiveUsersUseCase;
    const controller = buildController(useCase);
    const req = { query: { dryRun: 'false' } } as unknown as express.Request;
    const res = buildRes();

    await controller.deleteInactiveUsers(req, res);

    expect(useCase.execute as Mock).toHaveBeenCalledWith(false);
  });

  it('returns 500 when the use case is not configured', async () => {
    const controller = new OpsController({} as unknown as GetOpsMetricsUseCase);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();

    await controller.deleteInactiveUsers(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
  });
});

describe('OpsController.getCancelFunnel', () => {
  const buildController = (useCase?: GetCancelFunnelUseCase) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      useCase
    );

  it('passes the window down and returns the funnel payload', async () => {
    const payload = {
      stages: {
        cancel_started: 100,
        cancelled: 70,
      },
      since: '2026-06-01T00:00:00.000Z',
      as_of: '2026-07-01T00:00:00.000Z',
    };
    const useCase = {
      execute: vi.fn().mockResolvedValue(payload),
    } as unknown as GetCancelFunnelUseCase;
    const controller = buildController(useCase);
    const req = { query: { window: '14d' } } as unknown as express.Request;
    const res = buildRes();

    await controller.getCancelFunnel(req, res);

    expect(useCase.execute as Mock).toHaveBeenCalledWith('14d');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(payload);
  });

  it('responds 500 when the use case is not configured', async () => {
    const controller = buildController(undefined);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();

    await controller.getCancelFunnel(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.any(String) })
    );
  });

  it('responds 500 when the use case throws', async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new Error('db down')),
    } as unknown as GetCancelFunnelUseCase;
    const controller = buildController(useCase);
    const req = { query: {} } as unknown as express.Request;
    const res = buildRes();
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await controller.getCancelFunnel(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    errSpy.mockRestore();
  });
});

describe('OpsController.grantUnclaimedPass', () => {
  const buildController = (execute: Mock) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { execute } as unknown as GrantUnclaimedPassUseCase
    );

  it('returns 200 with the grant details on success', async () => {
    const expiresAt = new Date('2026-08-21T12:00:00Z');
    const execute = vi.fn().mockResolvedValue({
      success: true,
      userId: 42,
      kind: '24h',
      expiresAt,
    });
    const controller = buildController(execute);
    const req = {
      body: { anonymousPassId: 55, email: 'buyer@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.grantUnclaimedPass(req, res);

    expect(execute).toHaveBeenCalledWith({
      anonymousPassId: 55,
      email: 'buyer@example.com',
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      granted: true,
      userId: 42,
      kind: '24h',
      expiresAt: expiresAt.toISOString(),
    });
  });

  it('returns 404 when no pass matches the id', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'pass_not_found' });
    const controller = buildController(execute);
    const req = {
      body: { anonymousPassId: 999, email: 'buyer@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.grantUnclaimedPass(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 409 when the pass is already claimed by another account', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'already_claimed' });
    const controller = buildController(execute);
    const req = {
      body: { anonymousPassId: 55, email: 'buyer@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.grantUnclaimedPass(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('returns 409 naming the refund when the pass was refunded', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'refunded' });
    const controller = buildController(execute);
    const req = {
      body: { anonymousPassId: 55, email: 'buyer@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.grantUnclaimedPass(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      message: 'That pass was refunded.',
    });
  });

  it('returns 400 without calling the use case on a missing pass id', async () => {
    const execute = vi.fn();
    const controller = buildController(execute);
    const req = {
      body: { email: 'buyer@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.grantUnclaimedPass(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('returns 500 when the use case is not configured', async () => {
    const controller = new OpsController({} as unknown as GetOpsMetricsUseCase);
    const req = {
      body: { anonymousPassId: 55, email: 'buyer@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.grantUnclaimedPass(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });
});

describe('OpsController.setBlockIdIdentity', () => {
  const buildController = (useCase?: SetBlockIdIdentityUseCase) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      useCase
    );

  it('stores the override and returns the account id', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: true, userId: 21, blockIdIdentity: true });
    const controller = buildController({
      execute,
    } as unknown as SetBlockIdIdentityUseCase);
    const req = {
      body: { email: ' learner@example.com ', enabled: true },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.setBlockIdIdentity(req, res);

    expect(execute).toHaveBeenCalledWith({
      email: 'learner@example.com',
      enabled: true,
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      userId: 21,
      blockIdIdentity: true,
    });
  });

  it('returns 404 when no account matches the email', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'user_not_found' });
    const controller = buildController({
      execute,
    } as unknown as SetBlockIdIdentityUseCase);
    const req = {
      body: { email: 'nobody@example.com', enabled: false },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.setBlockIdIdentity(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      message: 'No account found for that email.',
    });
  });

  it.each([
    [{ email: 'not-an-email', enabled: true }],
    [{ email: 'learner@example.com', enabled: 'true' }],
    [{ enabled: true }],
  ])('returns 400 without calling the use case for body %o', async (body) => {
    const execute = vi.fn();
    const controller = buildController({
      execute,
    } as unknown as SetBlockIdIdentityUseCase);
    const req = { body } as unknown as express.Request;
    const res = buildRes();

    await controller.setBlockIdIdentity(req, res);

    expect(execute).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 500 when the use case is not configured', async () => {
    const controller = buildController(undefined);
    const req = {
      body: { email: 'learner@example.com', enabled: true },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.setBlockIdIdentity(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });
});

describe('OpsController.changeUserEmail', () => {
  const buildController = (useCase?: ChangeUserEmailUseCase) =>
    new OpsController(
      {} as unknown as GetOpsMetricsUseCase,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      useCase
    );

  it('returns 200 with the account id on success', async () => {
    const execute = vi.fn().mockResolvedValue({ success: true, userId: 42 });
    const controller = buildController({
      execute,
    } as unknown as ChangeUserEmailUseCase);
    const req = {
      body: { currentEmail: ' old@example.com ', newEmail: 'new@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.changeUserEmail(req, res);

    expect(execute).toHaveBeenCalledWith({
      currentEmail: 'old@example.com',
      newEmail: 'new@example.com',
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ userId: 42 });
  });

  it('returns 404 when no account matches the current email', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'user_not_found' });
    const controller = buildController({
      execute,
    } as unknown as ChangeUserEmailUseCase);
    const req = {
      body: { currentEmail: 'ghost@example.com', newEmail: 'new@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.changeUserEmail(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 409 when the new email already belongs to another account', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'new_email_taken' });
    const controller = buildController({
      execute,
    } as unknown as ChangeUserEmailUseCase);
    const req = {
      body: { currentEmail: 'old@example.com', newEmail: 'taken@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.changeUserEmail(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
  });

  it('returns 400 when the use case refuses the new email', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'invalid_email' });
    const controller = buildController({
      execute,
    } as unknown as ChangeUserEmailUseCase);
    const req = {
      body: { currentEmail: 'old@example.com', newEmail: 'new@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.changeUserEmail(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'A valid new email is required.',
    });
  });

  it('returns 409 when the new email matches the current one', async () => {
    const execute = vi
      .fn()
      .mockResolvedValue({ success: false, reason: 'same_email' });
    const controller = buildController({
      execute,
    } as unknown as ChangeUserEmailUseCase);
    const req = {
      body: { currentEmail: 'same@example.com', newEmail: 'same@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.changeUserEmail(req, res);

    expect(res.status).toHaveBeenCalledWith(409);
  });

  it.each([
    [{ currentEmail: 'not-an-email', newEmail: 'new@example.com' }],
    [{ currentEmail: 'old@example.com', newEmail: 'not-an-email' }],
    [{ currentEmail: 'old@example.com', newEmail: 'new@localhost' }],
    [{ currentEmail: 'old@example.com', newEmail: 'jane doe@example.com' }],
    [{ currentEmail: 'old@example.com', newEmail: '<new@example.com>' }],
    [{ newEmail: 'new@example.com' }],
  ])('returns 400 without calling the use case for body %o', async (body) => {
    const execute = vi.fn();
    const controller = buildController({
      execute,
    } as unknown as ChangeUserEmailUseCase);
    const req = { body } as unknown as express.Request;
    const res = buildRes();

    await controller.changeUserEmail(req, res);

    expect(execute).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 500 when the use case is not configured', async () => {
    const controller = buildController(undefined);
    const req = {
      body: { currentEmail: 'old@example.com', newEmail: 'new@example.com' },
    } as unknown as express.Request;
    const res = buildRes();

    await controller.changeUserEmail(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });
});

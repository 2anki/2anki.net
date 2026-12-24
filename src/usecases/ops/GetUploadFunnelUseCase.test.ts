import { vi, type Mock } from 'vitest';
import { GetUploadFunnelUseCase } from './GetUploadFunnelUseCase';
import {
  UploadFunnelResponse,
  UploadFunnelService,
} from '../../services/ops/UploadFunnelService';

const buildService = () => {
  const getMetrics = vi.fn().mockResolvedValue({} as UploadFunnelResponse);
  return {
    service: { getMetrics } as unknown as UploadFunnelService,
    getMetrics,
  };
};

const daysAgo = (call: Mock): number => {
  const since = call.mock.calls[0][0] as Date;
  return Math.round((Date.now() - since.getTime()) / (24 * 60 * 60 * 1000));
};

describe('GetUploadFunnelUseCase', () => {
  it('defaults to a 30-day window when none is provided', async () => {
    const { service, getMetrics } = buildService();

    await new GetUploadFunnelUseCase(service).execute(undefined);

    expect(daysAgo(getMetrics)).toBe(30);
  });

  it('honours a recognised window', async () => {
    const { service, getMetrics } = buildService();

    await new GetUploadFunnelUseCase(service).execute('7d');

    expect(daysAgo(getMetrics)).toBe(7);
  });

  it.each([
    'nonsense',
    'toString',
    'constructor',
    '__proto__',
    'hasOwnProperty',
  ])(
    'falls back to the default window for an unrecognised value: %s',
    async (window) => {
      const { service, getMetrics } = buildService();

      await new GetUploadFunnelUseCase(service).execute(window);

      expect(daysAgo(getMetrics)).toBe(30);
    }
  );
});

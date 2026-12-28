import { vi } from 'vitest';
import { Request, Response } from 'express';
import { EventsController } from './EventsController';
import { TrackEventUseCase } from '../usecases/events/TrackEventUseCase';
import { EventsSink } from '../services/events/EventsSink';
import { IEventsRepository } from '../data_layer/EventsRepository';

function makeFakeRepository(): IEventsRepository {
  return {
    insertEvents: vi.fn(async () => undefined),
    countByName: vi.fn(async () => 0),
    countDistinctUsers: vi.fn(async () => 0),
    countByNameForUser: vi.fn(async () => 0),
    lastEventAt: vi.fn(async () => null),
    groupPaywallShownByVariantAndSurface: vi.fn(async () => []),
    groupPaywallClicksByVariant: vi.fn(async () => []),
    groupUploadFunnel: vi.fn(async () => []),
    groupUploadFunnelByOrigin: vi.fn(async () => []),
    groupConversionFailedByReason: vi.fn(async () => ({
      paywall: 0,
      empty: 0,
      technical: 0,
    })),
  };
}

function trackWithClientOrigin(signupOrigin: string) {
  const useCase = new TrackEventUseCase(new EventsSink(makeFakeRepository()));
  const executeSpy = vi.spyOn(useCase, 'execute');
  const controller = new EventsController(useCase);
  const req = {
    body: {
      name: 'upload_page_viewed',
      props: { signup_origin: signupOrigin },
    },
    cookies: { anon_id: 'anon-x' },
  } as unknown as Request;
  const res = {
    locals: {},
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
  } as unknown as Response;
  controller.track(req, res);
  return executeSpy;
}

describe('EventsController client-supplied signup_origin', () => {
  it.each([
    ['/s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['//s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/s%2F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/users//r/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/USERS%2FR%2F9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/download/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/download/'],
    ['/download%2F%2F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/download/'],
    ['//v/9f3a2b1c8d7e6f5a4b3c2d1e', '/v/'],
  ])('stores %s as %s', (sent, expected) => {
    const executeSpy = trackWithClientOrigin(sent);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: { signup_origin: expected } })
    );
  });

  it('keeps an origin with no token as the client sent it', () => {
    const executeSpy = trackWithClientOrigin('/mcat');
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: { signup_origin: '/mcat' } })
    );
  });
});

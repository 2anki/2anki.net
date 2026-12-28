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

function track(signupOrigin: unknown, firstTouch?: string) {
  const useCase = new TrackEventUseCase(new EventsSink(makeFakeRepository()));
  const executeSpy = vi.spyOn(useCase, 'execute');
  const cookies: Record<string, string> = { anon_id: 'anon-x' };
  if (firstTouch != null) cookies.first_touch = firstTouch;
  const req = {
    body: {
      name: 'upload_page_viewed',
      props: { source: 'gift', signup_origin: signupOrigin },
    },
    cookies,
  } as unknown as Request;
  const res = {
    locals: {},
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
  } as unknown as Response;
  new EventsController(useCase).track(req, res);
  return executeSpy;
}

describe('EventsController client signup_origin outside the landing path shape', () => {
  it.each([
    [' /s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10'],
    ['https://2anki.net/s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10'],
    ['/pricing?ref=abc'],
    [`/${'a'.repeat(200)}`],
    [''],
    [['/s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10']],
    [{ path: '/s/0b7c6a1e' }],
  ])('drops %j when there is no first touch', (sent) => {
    const executeSpy = track(sent);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: { source: 'gift' } })
    );
  });

  it('uses the first touch origin when the client sends one it cannot keep', () => {
    const executeSpy = track(
      'https://2anki.net/s/0b7c6a1e',
      JSON.stringify({ landingPath: '/nclex' })
    );
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        props: { source: 'gift', signup_origin: '/nclex' },
      })
    );
  });

  it('keeps the AI gift origin the web sign-up form sends', () => {
    const executeSpy = track(
      'upload_card_ai',
      JSON.stringify({ landingPath: '/nclex' })
    );
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        props: { source: 'gift', signup_origin: 'upload_card_ai' },
      })
    );
  });

  it('keeps a landing path origin the client sends', () => {
    const executeSpy = track('/biology-flashcards');
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        props: { source: 'gift', signup_origin: '/biology-flashcards' },
      })
    );
  });

  it.each([
    ['upload card ai'],
    ['Upload_Card_AI'],
    ['notion_oauth'],
    ['9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'],
  ])('drops the origin token %j the web client never sends', (sent) => {
    const executeSpy = track(sent);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: { source: 'gift' } })
    );
  });
});

import { vi } from 'vitest';
import { Request, Response } from 'express';
import { EventsController } from './EventsController';
import { TrackEventUseCase } from '../usecases/events/TrackEventUseCase';
import { EventsSink } from '../services/events/EventsSink';
import { IEventsRepository } from '../data_layer/EventsRepository';
import * as path from 'path';
import * as fs from 'fs';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../lib/featureFlags/signedInWallSplit';

const heldCredits = vi.hoisted(() => ({
  giftGrant: null as null | { id: number },
  purchased: 0,
}));
vi.mock('../data_layer', () => ({ getDatabase: () => ({}) }));
vi.mock('../data_layer/createAiGiftReaders', () => ({
  createAiGiftReaders: () => ({
    findGrant: async () => heldCredits.giftGrant,
  }),
}));
vi.mock('../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    sumActivePurchasedCredits: async () => heldCredits.purchased,
  }),
}));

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

function buildMocks(opts: {
  userId?: number | null;
  anonId?: string | null;
  firstTouch?: string;
  consent?: 'granted' | 'denied';
}) {
  const repo = makeFakeRepository();
  const sink = new EventsSink(repo);
  const useCase = new TrackEventUseCase(sink);
  const executeSpy = vi.spyOn(useCase, 'execute');
  const controller = new EventsController(useCase);

  const cookies: Record<string, string> = {};
  if (opts.anonId != null) cookies.anon_id = opts.anonId;
  if (opts.firstTouch != null) cookies.first_touch = opts.firstTouch;
  if (opts.consent != null) cookies.cookie_consent = opts.consent;

  const req = {
    body: {},
    cookies,
  } as unknown as Request;

  const res = {
    locals: { owner: opts.userId ?? undefined },
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
  } as unknown as Response;

  return { controller, req, res, executeSpy, sink, repo };
}

describe('EventsController', () => {
  it('returns 400 when name is missing', () => {
    const { controller, req, res } = buildMocks({});
    req.body = {};
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when the body is unparseable (Express 5 leaves it undefined)', () => {
    const { controller, req, res } = buildMocks({});
    (req as { body?: unknown }).body = undefined;
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when name is not a string', () => {
    const { controller, req, res } = buildMocks({});
    req.body = { name: 42 };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when name exceeds 64 characters', () => {
    const { controller, req, res } = buildMocks({});
    req.body = { name: 'a'.repeat(65) };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when props is an array', () => {
    const { controller, req, res } = buildMocks({});
    req.body = { name: 'deck_downloaded', props: [1, 2, 3] };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when props exceed 1KB', () => {
    const { controller, req, res } = buildMocks({});
    req.body = {
      name: 'deck_downloaded',
      props: { data: 'x'.repeat(1025) },
    };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 202 with a valid known event', () => {
    const { controller, req, res } = buildMocks({
      userId: 5,
      anonId: 'anon-x',
    });
    req.body = { name: 'deck_downloaded' };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('returns 202 for paywall_dismissed (AC #1)', () => {
    const { controller, req, res } = buildMocks({ userId: 1 });
    req.body = { name: 'paywall_dismissed' };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('returns 202 for pricing_left (AC #2)', () => {
    const { controller, req, res } = buildMocks({ userId: 1 });
    req.body = { name: 'pricing_left' };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it('returns 202 for upload_failed (AC #3)', () => {
    const { controller, req, res } = buildMocks({ userId: 1 });
    req.body = { name: 'upload_failed' };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it.each([
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Mobile/15E148',
      'mobile',
    ],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      'desktop',
    ],
  ])(
    'adds the device to upload_submitted so it lines up with the server upload_started (%s)',
    (userAgent, device) => {
      const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
      req.headers = { 'user-agent': userAgent };
      req.body = { name: 'upload_submitted', props: { input_format: 'pdf' } };
      controller.track(req, res);
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          props: expect.objectContaining({ input_format: 'pdf', device }),
        })
      );
    }
  );

  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36',
  ])('answers 202 and records nothing for %s', (userAgent) => {
    const { controller, req, res, executeSpy } = buildMocks({
      anonId: 'anon-bot',
    });
    req.headers = { 'user-agent': userAgent };
    req.body = { name: 'upload_page_viewed', props: {} };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['the 2anki iOS app', '2anki/42 CFNetwork/1568.100.1 Darwin/24.0.0'],
    [
      'an Instagram in-app browser',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 340.0.0.22.109',
    ],
    [
      'an Android WebView',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36',
    ],
    [
      'desktop Chrome',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    ],
  ])('still records an event from %s', (_label, userAgent) => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 3 });
    req.headers = { 'user-agent': userAgent };
    req.body = { name: 'upload_page_viewed', props: {} };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'upload_page_viewed', userId: 3 })
    );
  });

  it('leaves other events without a device', () => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.headers = { 'user-agent': 'Mozilla/5.0 (iPhone) Mobile' };
    req.body = { name: 'deck_downloaded', props: {} };
    controller.track(req, res);
    const props = executeSpy.mock.calls[0][0].props;
    expect(props).not.toHaveProperty('device');
  });

  it('records unknown event name tagged with unknown:true and does not 400 (AC #4)', () => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: 'not_a_real_event_xyzzy' };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ unknown: true })
    );
  });

  it.each(['upload_ai_rebuild_shown', 'upload_ai_rebuild_clicked'])(
    'accepts the retired %s from a page opened before its offer was removed, tagged unknown',
    (eventName) => {
      const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
      req.body = { name: eventName, props: { format: 'pdf' } };
      controller.track(req, res);
      expect(res.status).toHaveBeenCalledWith(202);
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: eventName, unknown: true })
      );
    }
  );

  it.each([
    ['a signed-in user', { userId: 5 }, 5],
    ['a signed-out visitor', { anonId: 'anon-x', consent: 'granted' }, null],
    [
      'a signed-out visitor without consent',
      { anonId: 'anon-x', consent: 'denied' },
      null,
    ],
  ] as const)(
    'stores the low-rating reason from %s with its fixed tag',
    (_label, who, expectedUserId) => {
      const { controller, req, res, sink, executeSpy } = buildMocks(who);
      const recordSpy = vi.spyOn(sink, 'record');
      req.body = {
        name: 'deck_feedback_reason_picked',
        props: { reason: 'empty_deck', job_id: 12, upload_id: null },
      };
      controller.track(req, res);
      expect(res.status).toHaveBeenCalledWith(202);
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ unknown: false })
      );
      expect(recordSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'deck_feedback_reason_picked',
          user_id: expectedUserId,
          props: { reason: 'empty_deck', job_id: 12, upload_id: null },
        })
      );
    }
  );

  it('known events are NOT tagged unknown', () => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: 'deck_downloaded' };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ unknown: false })
    );
  });

  it('attaches signup_origin from the first_touch cookie so anon events segment by origin', () => {
    const { controller, req, res, executeSpy } = buildMocks({
      anonId: 'anon-x',
      firstTouch: JSON.stringify({ landingPath: '/nclex' }),
    });
    req.body = { name: 'upload_page_viewed' };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: { signup_origin: '/nclex' } })
    );
  });

  it('attaches only the reset route prefix when the first touch was an encoded reset link', () => {
    const { controller, req, res, executeSpy } = buildMocks({
      anonId: 'anon-x',
      firstTouch: JSON.stringify({
        landingPath: '/users%2Fr%2F9f3a2b1c8d7e6f5a4b3c2d1e',
      }),
    });
    req.body = { name: 'upload_page_viewed' };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: { signup_origin: '/users/r/' } })
    );
  });

  it('does not override a client-supplied signup_origin', () => {
    const { controller, req, res, executeSpy } = buildMocks({
      firstTouch: JSON.stringify({ landingPath: '/nclex' }),
    });
    req.body = {
      name: 'upload_page_viewed',
      props: { signup_origin: '/mcat' },
    };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: { signup_origin: '/mcat' } })
    );
  });

  it('leaves props untouched when there is no first_touch cookie', () => {
    const { controller, req, res, executeSpy } = buildMocks({ anonId: 'a' });
    req.body = { name: 'upload_page_viewed' };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ props: {} })
    );
  });

  it('reads userId from res.locals.owner and never from request body', () => {
    const { controller, req, res, executeSpy } = buildMocks({
      userId: 99,
      anonId: 'anon-y',
    });
    req.body = { name: 'deck_downloaded', props: { user_id: 1 } };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 99 })
    );
  });

  it.each(['upload_started', 'conversion_succeeded'])(
    'answers 202 to a client-posted %s but stores nothing, since only the server writes it',
    async (name) => {
      const { controller, req, res, sink, repo } = buildMocks({ userId: 1 });
      req.body = { name };
      controller.track(req, res);
      await sink.flush();

      expect(res.status).toHaveBeenCalledWith(202);
      expect(repo.insertEvents).not.toHaveBeenCalled();
    }
  );

  it('reads anonymousId from cookie when tracking is allowed', () => {
    const { controller, req, res, executeSpy } = buildMocks({
      anonId: 'cookie-anon',
      consent: 'granted',
    });
    req.body = { name: 'upload_error_chat_shown' };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ anonymousId: 'cookie-anon' })
    );
  });

  it('drops anonymousId after Only necessary, and in the EEA before any choice', () => {
    const denied = buildMocks({ anonId: 'cookie-anon', consent: 'denied' });
    denied.req.body = { name: 'upload_error_chat_shown' };
    denied.controller.track(denied.req, denied.res);
    expect(denied.executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ anonymousId: null })
    );

    const undecided = buildMocks({ anonId: 'cookie-anon' });
    undecided.req.body = { name: 'upload_error_chat_shown' };
    undecided.controller.track(undecided.req, undecided.res);
    expect(undecided.executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ anonymousId: null })
    );
  });

  it('passes null anonymousId when cookie is absent', () => {
    const { controller, req, res, executeSpy } = buildMocks({});
    req.body = { name: 'deck_downloaded' };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ anonymousId: null })
    );
  });

  it.each([
    'photo_entry_point_viewed',
    'photo_entry_point_clicked',
    'photo_upload_started',
    'photo_quota_reached',
  ])('returns 202 for new photo event: %s', (eventName) => {
    const { controller, req, res } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it.each([
    'sidebar_auto_minimize_fired',
    'sidebar_auto_minimize_reverted',
    'card_size_selected',
  ])('returns 202 for sidebar/card-size event: %s', (eventName) => {
    const { controller, req, res } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
  });

  it.each([
    'upload_ai_badge_viewed',
    'upload_ai_free_badge_clicked',
    'upload_ai_turned_on',
    'upload_ai_turned_off',
  ])('records client event %s as known, not unknown', (eventName) => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: eventName, unknown: false })
    );
  });

  it.each([
    'ankify_review_session_started',
    'ankify_review_completed',
    'ankify_review_session_exited',
  ])('accepts Ankify review event %s as known, not unknown', (eventName) => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: eventName, unknown: false })
    );
  });

  it.each([
    'native_app_page_viewed',
    'native_app_interest_clicked',
    'native_app_store_clicked',
  ])('accepts native-app event %s as known, not unknown', (eventName) => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: eventName, unknown: false })
    );
  });

  // Native app funnel (#5094): open, sign-in, purchase outcome, and the
  // on-device card limit (Laer-Smart/2anki.app#95).
  it.each([
    'native_app_opened',
    'native_signin_completed',
    'native_purchase_result',
    'native_limit_hit',
  ])('accepts native funnel event %s as known, not unknown', (eventName) => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: eventName, unknown: false })
    );
  });

  // Native import funnel: the steps between opening the app and a deck
  // existing, and the sign-in gate (Laer-Smart/2anki.app).
  it.each([
    'native_import_attempted',
    'native_import_failed',
    'native_signin_gate_shown',
  ])('accepts native import event %s as known, not unknown', (eventName) => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: eventName, unknown: false })
    );
  });

  // The app sends device_class on every native event. It is not named device,
  // which the server sets from the user agent on upload_submitted.
  it('passes the native device_class prop through unchanged', () => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = {
      name: 'native_import_attempted',
      props: { entry: 'file_picker', format: 'markdown', device_class: 'ipad' },
    };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'native_import_attempted',
        props: {
          entry: 'file_picker',
          format: 'markdown',
          device_class: 'ipad',
        },
      })
    );
  });

  // native_app_opened fires at launch and native_limit_hit can fire with no
  // account, so a signed-out device's events must land under its anon id.
  it.each(['native_app_opened', 'native_limit_hit'])(
    'records signed-out native event %s under the anonymous id',
    (eventName) => {
      const { controller, req, res, executeSpy } = buildMocks({
        anonId: 'native-anon-2',
        consent: 'granted',
      });
      req.body = { name: eventName, props: { os: 'ios' } };
      controller.track(req, res);
      expect(res.status).toHaveBeenCalledWith(202);
      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: eventName,
          userId: null,
          anonymousId: 'native-anon-2',
          unknown: false,
        })
      );
    }
  );

  // The app sends native_signin_completed right after sign-in with its session
  // cookie and its anon_id cookie, so the row carries both ids and ties the
  // device's earlier anonymous events to the account, for an existing account
  // as well as a new one.
  it('records native_signin_completed with both the account and the anonymous id', () => {
    const { controller, req, res, executeSpy } = buildMocks({
      userId: 42,
      anonId: 'native-anon-1',
      consent: 'granted',
    });
    req.body = { name: 'native_signin_completed', props: { method: 'apple' } };
    controller.track(req, res);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'native_signin_completed',
        userId: 42,
        anonymousId: 'native-anon-1',
        unknown: false,
      })
    );
  });

  it.each([
    'image_only_photo_deck_shown',
    'image_only_photo_deck_clicked',
    'photo_landing_start_clicked',
    'docs_start_clicked',
    'answers_connector_clicked',
    'ankify_decklist_sorted',
    'empty_back_notice_shown',
  ])('accepts client event %s as known, not unknown', (eventName) => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: eventName };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: eventName, unknown: false })
    );
  });

  it('accepts columns_guessed_notice_shown as known, not unknown', () => {
    const { controller, req, res, executeSpy } = buildMocks({ userId: 1 });
    req.body = { name: 'columns_guessed_notice_shown' };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'columns_guessed_notice_shown',
        unknown: false,
      })
    );
  });
});

describe('EventsController — the signed-in wall split arm on the partial offer', () => {
  function splitFlag(on: boolean) {
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG ? on : null),
        set: () => Promise.resolve(null),
      },
    });
  }

  async function recordedProps(
    name: string,
    userId: number | null,
    sentArm?: string
  ): Promise<unknown> {
    const { controller, req, res, executeSpy } = buildMocks({ userId });
    req.body = {
      name,
      props: {
        cards_held_back: 5,
        saved: true,
        ...(sentArm == null ? {} : { wall_split_arm: sentArm }),
      },
    };
    controller.track(req, res);
    expect(res.status).toHaveBeenCalledWith(202);
    await vi.waitFor(() => expect(executeSpy).toHaveBeenCalledTimes(1));
    return executeSpy.mock.calls[0][0].props;
  }

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    heldCredits.giftGrant = null;
    heldCredits.purchased = 0;
  });

  it.each([
    ['a gift holder', () => (heldCredits.giftGrant = { id: 3 })],
    ['a pack holder', () => (heldCredits.purchased = 250)],
  ])(
    'adds no arm for %s, who is outside the test',
    async (_label, holdCredits) => {
      splitFlag(true);
      holdCredits();

      await expect(
        recordedProps('monthly_partial_offer_shown', 42)
      ).resolves.toEqual({ cards_held_back: 5, saved: true });
    }
  );

  it.each([
    ['a subscriber or pass holder', { subscriber: true }],
    ['a lifetime account', { patreon: true }],
  ])(
    'adds no arm for %s, who is paying and outside the test',
    async (_label, payingLocals) => {
      splitFlag(true);
      const { controller, req, res, executeSpy } = buildMocks({ userId: 42 });
      Object.assign(res.locals, payingLocals);
      req.body = {
        name: 'monthly_partial_offer_shown',
        props: { cards_held_back: 5, saved: true },
      };

      controller.track(req, res);

      await vi.waitFor(() => expect(executeSpy).toHaveBeenCalledTimes(1));
      expect(executeSpy.mock.calls[0][0]).toMatchObject({
        userId: 42,
        props: { cards_held_back: 5, saved: true },
      });
      expect(executeSpy.mock.calls[0][0].props).not.toHaveProperty(
        'wall_split_arm'
      );
    }
  );

  it.each([
    [42, 'wall'],
    [43, 'control'],
  ])(
    'adds the arm of account %s (%s) while the flag is on',
    async (id, arm) => {
      splitFlag(true);

      await expect(
        recordedProps('monthly_partial_offer_shown', id)
      ).resolves.toEqual({
        cards_held_back: 5,
        saved: true,
        wall_split_arm: arm,
      });
    }
  );

  it('records the event unchanged while the flag is off', async () => {
    splitFlag(false);

    await expect(
      recordedProps('monthly_partial_offer_shown', 42)
    ).resolves.toEqual({ cards_held_back: 5, saved: true });
  });

  it('records the event unchanged for a signed-out visitor', async () => {
    splitFlag(true);

    await expect(
      recordedProps('monthly_partial_offer_shown', null)
    ).resolves.toEqual({ cards_held_back: 5, saved: true });
  });

  it.each([
    ['monthly_partial_offer_shown', true, { wall_split_arm: 'wall' }],
    ['monthly_partial_offer_shown', false, {}],
    ['paywall_shown', true, {}],
  ])(
    'never takes the arm of %s from the browser (flag on: %s)',
    async (name, flagOn, armProps) => {
      splitFlag(flagOn);

      await expect(recordedProps(name, 42, 'control')).resolves.toEqual({
        cards_held_back: 5,
        saved: true,
        ...armProps,
      });
    }
  );

  it('adds no arm to any other browser event', async () => {
    splitFlag(true);

    await expect(recordedProps('paywall_upgrade_clicked', 42)).resolves.toEqual(
      { cards_held_back: 5, saved: true }
    );
  });
});

describe('EventsController — regression: all client events return 202 (AC #5)', () => {
  const clientEventsPath = path.resolve(
    __dirname,
    '../../web/src/lib/analytics/events.ts'
  );

  const clientEventsSource = fs.readFileSync(clientEventsPath, 'utf-8');
  const matches = clientEventsSource.matchAll(/'([a-z_]+)'/g);
  const clientEventNames = [...matches]
    .map((m) => m[1])
    .filter((n) => n !== 'as');

  it.each(clientEventNames)(
    'server returns 202 for client event: %s',
    (eventName) => {
      const { controller, req, res } = buildMocks({ userId: 1 });
      req.body = { name: eventName };
      controller.track(req, res);
      expect(res.status).toHaveBeenCalledWith(202);
    }
  );
});

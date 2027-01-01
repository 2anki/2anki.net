import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';

const recorded = vi.hoisted(() => ({
  events: [] as { name: string; props: Record<string, unknown> }[],
  sessionLocals: {} as Record<string, unknown>,
}));

vi.mock('../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));
vi.mock('../data_layer/createAiGiftReaders', () => ({
  createAiGiftReaders: () => ({ findGrant: async () => null }),
}));
vi.mock('../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({ sumActivePurchasedCredits: async () => 0 }),
}));
vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: vi.fn(() => ({
    record: (event: { name: string; props: Record<string, unknown> }) =>
      recorded.events.push(event),
  })),
}));
vi.mock('./middleware/configureUserLocal', () => ({
  configureUserLocal: vi.fn(
    async (_req: express.Request, res: express.Response) => {
      Object.assign(res.locals, recorded.sessionLocals);
    }
  ),
}));

import EventsRouter from './EventsRouter';
import { configureUserLocal } from './middleware/configureUserLocal';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../lib/featureFlags/signedInWallSplit';

const WALL_ARM_ACCOUNT = 42;

async function postEvent(name: string): Promise<number> {
  const app = express();
  app.use(express.json());
  app.use(EventsRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/events/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        props: { cards_held_back: 5, saved: true },
      }),
    });
    return res.status;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function recordedProps(name: string) {
  expect(await postEvent(name)).toBe(202);
  await vi.waitFor(() => expect(recorded.events).toHaveLength(1));
  return recorded.events[0].props;
}

describe('POST /api/events/track, the partial offer of a paying account', () => {
  beforeEach(() => {
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG ? true : null),
        set: () => Promise.resolve(null),
      },
    });
  });

  afterEach(() => {
    __resetFeatureFlagModuleForTests();
    recorded.events = [];
    recorded.sessionLocals = {};
    vi.mocked(configureUserLocal).mockClear();
  });

  it.each([
    ['a subscriber or pass holder', { subscriber: true }],
    ['a lifetime account', { patreon: true }],
  ])(
    'records the offer of %s in the wall arm with no arm',
    async (_label, payingLocals) => {
      recorded.sessionLocals = { owner: WALL_ARM_ACCOUNT, ...payingLocals };

      await expect(
        recordedProps('monthly_partial_offer_shown')
      ).resolves.toEqual({ cards_held_back: 5, saved: true });
    }
  );

  it('still adds the arm to the offer of a free account in the wall arm', async () => {
    recorded.sessionLocals = {
      owner: WALL_ARM_ACCOUNT,
      patreon: false,
      subscriber: false,
    };

    await expect(recordedProps('monthly_partial_offer_shown')).resolves.toEqual(
      { cards_held_back: 5, saved: true, wall_split_arm: 'wall' }
    );
  });

  it('reads the plan only for the partial offer, not for every other event', async () => {
    await recordedProps('paywall_upgrade_clicked');

    expect(configureUserLocal).not.toHaveBeenCalled();
  });
});

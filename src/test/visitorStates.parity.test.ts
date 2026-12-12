import { join } from 'node:path';

import { isPaying } from '../lib/isPaying';
import { hasAnkifyAccess } from '../lib/ankify/access';
import { OPS_OWNER_EMAIL } from '../routes/middleware/RequireOpsAccess';
import { MONTHLY_CARD_LIMIT } from '../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  VISITOR_POPULATIONS,
  type PopulationSkips,
  type VisitorPopulation,
} from './visitorPopulations';
import {
  SERVER_VISITOR_STATES,
  VISITOR_AUTO_SYNC_PRODUCT_ID,
} from './visitorStates';
import { TYPED_SKIP, UNTYPED_SKIPS } from './visitorSkipRuleCases';

interface WebUserLocals {
  user?: { id?: number; patreon?: boolean; disposable_email?: boolean };
  locals?: Record<string, unknown>;
  features?: { ops?: boolean };
  autoSyncActive?: boolean;
}

interface WebVisitorState {
  population: VisitorPopulation;
  isLoggedIn: boolean;
  userLocals: WebUserLocals;
  cardUsage: {
    cards_used: number;
    cards_limit: number;
    unlimited: boolean;
  } | null;
}

interface WebTwin {
  VISITOR_STATE_BY_POPULATION: Record<VisitorPopulation, WebVisitorState>;
  coveredVisitorStates(skip: PopulationSkips): WebVisitorState[];
}

const WEB_TWIN = join(__dirname, '../../web/src/test/visitorStates.ts');
const GATING_KEYS = ['owner', 'subscriber', 'patreon', 'planSource'];

let web: WebTwin;

beforeAll(async () => {
  web = (await import(WEB_TWIN)) as WebTwin;
});

function webState(population: VisitorPopulation): WebVisitorState {
  return web.VISITOR_STATE_BY_POPULATION[population];
}

describe('web and server visitor states', () => {
  it.each([...VISITOR_POPULATIONS])(
    'signs %s in on both sides or neither',
    (population) => {
      expect(webState(population).isLoggedIn).toBe(
        SERVER_VISITOR_STATES[population].user != null
      );
    }
  );

  it.each(VISITOR_POPULATIONS.filter((p) => p !== 'signed-out'))(
    'gives %s the server res.locals on every key the web state sets',
    (population) => {
      const webLocals = webState(population).userLocals.locals ?? {};
      const serverLocals = SERVER_VISITOR_STATES[population].locals;
      expect(Object.keys(webLocals)).toEqual(
        expect.arrayContaining(GATING_KEYS)
      );
      for (const [key, value] of Object.entries(webLocals)) {
        expect([key, value]).toEqual([key, serverLocals[key] ?? null]);
      }
    }
  );

  it.each([...VISITOR_POPULATIONS])(
    'gives %s the locals endpoint flags the server derives',
    (population) => {
      const server = SERVER_VISITOR_STATES[population];
      const { userLocals } = webState(population);
      const paying = isPaying(server.locals);
      expect({
        ops: userLocals.features?.ops === true,
        autoSyncActive: userLocals.autoSyncActive === true,
        patreon: userLocals.user?.patreon === true,
        disposableEmail: userLocals.user?.disposable_email === true,
      }).toEqual({
        ops: server.user?.email === OPS_OWNER_EMAIL,
        autoSyncActive:
          server.user != null &&
          hasAnkifyAccess(
            server.user,
            server.subscriptions,
            VISITOR_AUTO_SYNC_PRODUCT_ID
          ),
        patreon: server.user?.patreon === true,
        disposableEmail: server.user?.disposable_email === true && !paying,
      });
    }
  );

  it.each([...VISITOR_POPULATIONS])(
    'gives %s the card usage the server would report',
    (population) => {
      const server = SERVER_VISITOR_STATES[population];
      const usage = webState(population).cardUsage;
      if (server.user == null) {
        expect(usage).toBeNull();
        return;
      }
      expect({
        unlimited: usage?.unlimited,
        atLimit: (usage?.cards_used ?? 0) >= MONTHLY_CARD_LIMIT,
        limit: usage?.cards_limit,
      }).toEqual({
        unlimited: isPaying(server.locals),
        atLimit: server.cardsUsedThisMonth >= MONTHLY_CARD_LIMIT,
        limit: MONTHLY_CARD_LIMIT,
      });
    }
  );

  it.each(UNTYPED_SKIPS)(
    'the web twin refuses a skip with %s',
    (_label, makeSkip) => {
      expect(() =>
        web.coveredVisitorStates(makeSkip() as PopulationSkips)
      ).toThrow(expect.objectContaining({ name: 'UntypedSkipError' }));
    }
  );

  it('the web twin takes the same typed skip', () => {
    expect(
      web.coveredVisitorStates(TYPED_SKIP).map((state) => state.population)
    ).toEqual(VISITOR_POPULATIONS.filter((p) => p !== 'signed-out'));
  });
});

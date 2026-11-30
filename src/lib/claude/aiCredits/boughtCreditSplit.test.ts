import { splitChargeOnBoughtCredits as mainSplit } from '../../../test/fixtures/mainBoughtCreditSplit';
import {
  CreditLedger,
  DAY_MS,
  monthlyPlan,
  serialisingLock,
  usageRow,
} from '../../../test/fakes/creditLedger';
import { GrantCreditsLeft } from './balance';
import {
  SettlementState,
  splitChargeOnBoughtCredits,
} from './boughtCreditSplit';
import { writeAiUsageRow } from './settleUsageOnBoughtCredits';

const JUNE = Date.UTC(2026, 5, 1);

describe('splitChargeOnBoughtCredits', () => {
  it('lands a charge on the pack that still holds credits when spend before the ledger took the plan past its allowance', async () => {
    const ledger = new CreditLedger(monthlyPlan(JUNE));
    await ledger.buyPack(JUNE, 'pi_a');
    ledger.events.push(usageRow(4, JUNE + DAY_MS));
    await ledger.buyPack(JUNE + 2 * DAY_MS, 'pi_b');
    const at = JUNE + 3 * DAY_MS;

    await writeAiUsageRow(
      usageRow(2, at),
      ledger.settlementStore(serialisingLock()),
      () => new Date(at)
    );

    expect(ledger.events[1].props).toMatchObject({
      bought_credits: 200,
      bought_credit_grants: { '1': 150, '2': 50 },
    });
  });

  it('places no overflow on a pack bought after the last unsplit row', () => {
    const split = splitChargeOnBoughtCredits(60, {
      planCreditsLeft: -30,
      unsplitOverflow: 30,
      overflowBefore: new Date(JUNE + DAY_MS),
      grants: [
        {
          id: 1,
          expiresAt: new Date(JUNE + 90 * DAY_MS),
          createdAt: new Date(JUNE + 2 * DAY_MS),
          creditsLeft: 50,
        },
      ],
    });

    expect(split).toEqual({ boughtCredits: 50, byGrant: { '1': 50 } });
  });

  it("splits exactly as main's split whenever no unsplit row overspent the plan, over 20 000 seeded states", () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const differences: string[] = [];
    for (let i = 0; i < 20_000; i += 1) {
      const grants: GrantCreditsLeft[] = Array.from(
        { length: Math.floor(random() * 4) },
        (_, index) => ({
          id: index + 1,
          expiresAt: new Date(JUNE + Math.floor(random() * 90) * DAY_MS),
          createdAt: new Date(JUNE - Math.floor(random() * 30) * DAY_MS),
          creditsLeft: Math.round((random() * 300 - 20) * 100) / 100,
        })
      );
      const planCreditsLeft = Math.round((random() * 700 - 400) * 100) / 100;
      const state: SettlementState = {
        planCreditsLeft,
        grants,
        unsplitOverflow:
          planCreditsLeft >= 0 || random() < 0.5 ? 0 : -planCreditsLeft,
        overflowBefore: random() < 0.5 ? null : new Date(JUNE),
      };
      if ((state.unsplitOverflow ?? 0) > 0 && state.overflowBefore != null) {
        continue;
      }
      const cost = Math.round(random() * 15000) / 100;
      const head = splitChargeOnBoughtCredits(cost, state);
      const main = mainSplit(cost, state);
      if (JSON.stringify(head) !== JSON.stringify(main)) {
        differences.push(
          `${i}: ${JSON.stringify({ cost, state, head, main })}`
        );
      }
    }
    expect(differences.slice(0, 3)).toEqual([]);
  });
});

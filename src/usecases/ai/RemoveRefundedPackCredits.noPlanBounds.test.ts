import { vi } from 'vitest';
import type StripeTypes from 'stripe';
import { computeAiCreditBalance } from '../../lib/claude/aiCredits/balance';
import { writeAiUsageRow } from '../../lib/claude/aiCredits/settleUsageOnBoughtCredits';
import {
  CreditLedger,
  DAY_MS,
  LEDGER_USER_ID,
  NO_PLAN,
  serialisingLock,
  usageRow,
} from '../../test/fakes/creditLedger';
import { RemoveRefundedPackCreditsUseCase } from './RemoveRefundedPackCreditsUseCase';

const START = Date.UTC(2026, 5, 1);
const HISTORIES = 2000;

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// Accounts with no plan keep main's pooled balance, so how a refund splits
// spend recorded before the ledger between two packs held at once is an
// approximation. What it may never do: take more than the refunded pack
// holds, more than the account's bought balance, anything the ledger shows
// on the other pack, or take the balance below zero.
describe('a refund on an account with no plan holding two packs', () => {
  it(`keeps four bounds over ${HISTORIES} seeded histories`, async () => {
    const broken: string[] = [];
    let refunds = 0;
    for (let seed = 1; seed <= HISTORIES; seed += 1) {
      const random = mulberry32(seed);
      const ledger = new CreditLedger(() => NO_PLAN);
      const lock = serialisingLock();
      const useCase = new RemoveRefundedPackCreditsUseCase(
        ledger.refundStore(lock),
        { checkout: { sessions: { list: vi.fn() } } } as unknown as Pick<
          StripeTypes,
          'checkout'
        >,
        async () => LEDGER_USER_ID
      );
      const raw = async (t: number) =>
        (
          await computeAiCreditBalance(
            LEDGER_USER_ID,
            new Date(t),
            ledger.readers()
          )
        )?.rawCredits ?? 0;
      const ledgerLeft = async (grantId: number, t: number) =>
        (
          await ledger.readers().activeGrantsLeft(LEDGER_USER_ID, new Date(t))
        ).find((left) => left.id === grantId)?.creditsLeft ?? 0;

      const boughtA = START + Math.floor(random() * 20) * DAY_MS;
      const boughtB = boughtA + (1 + Math.floor(random() * 40)) * DAY_MS;
      const deployAt = START + Math.floor(random() * 120) * DAY_MS;
      await ledger.buyPack(boughtA, 'pi_1');
      let boughtSecond = false;
      const refunded = new Map<number, number>();
      let at = START;
      for (let step = 0; step < 14; step += 1) {
        at += Math.floor(random() * 9 * DAY_MS) + 1;
        if (!boughtSecond && at >= boughtB) {
          await ledger.buyPack(boughtB, 'pi_2');
          boughtSecond = true;
        }
        if (random() < 0.6) {
          const costUsd = Math.round((random() * 1.6 + 0.01) * 10000) / 10000;
          if ((await raw(at)) < costUsd * 100) continue;
          if (at < deployAt) {
            ledger.events.push(usageRow(costUsd, at));
          } else {
            await writeAiUsageRow(
              usageRow(costUsd, at),
              ledger.settlementStore(lock),
              () => new Date(at)
            );
          }
          continue;
        }
        const packs = boughtSecond ? 2 : 1;
        const pack = 1 + Math.floor(random() * packs);
        const other = pack === 1 ? 2 : 1;
        const before = refunded.get(pack) ?? 0;
        const full = random() < 0.5 || before >= 499;
        const reversedCents = full
          ? 500
          : before + 1 + Math.floor(random() * (499 - before));
        refunded.set(pack, reversedCents);

        const creditsBefore = ledger.grantCredits(pack);
        const rawBefore = await raw(at);
        const otherBefore = packs === 2 ? await ledgerLeft(other, at) : 0;
        await useCase.execute(
          {
            paymentIntentId: `pi_${pack}`,
            reason: 'refund',
            full,
            amountCents: 500,
            reversedCents,
            payer: { customerId: 'cus_1', email: null, metadata: null },
          },
          new Date(at)
        );
        refunds += 1;
        const removed = creditsBefore - ledger.grantCredits(pack);
        const rawAfter = await raw(at);
        const label = `seed ${seed} day ${(at - START) / DAY_MS} pack ${pack}`;
        if (removed > creditsBefore) {
          broken.push(`${label}: removed ${removed} of ${creditsBefore}`);
        }
        if (removed > Math.max(0, rawBefore) + 1e-9) {
          broken.push(`${label}: removed ${removed}, balance ${rawBefore}`);
        }
        if (packs === 2 && (await ledgerLeft(other, at)) < otherBefore) {
          broken.push(`${label}: the other pack lost credits`);
        }
        if (rawAfter < Math.min(0, rawBefore) - 1e-9) {
          broken.push(`${label}: balance ${rawBefore} to ${rawAfter}`);
        }
      }
    }
    expect(broken.slice(0, 5)).toEqual([]);
    expect(refunds).toBeGreaterThan(HISTORIES);
  });
});

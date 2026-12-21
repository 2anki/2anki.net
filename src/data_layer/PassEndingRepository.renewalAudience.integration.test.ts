import { requireVerified } from './ciDatabaseGuard';
import { type CiKnexHandle, openCiKnex, openCiTestDatabase } from './ciMigrate';
import type { PassKind } from './UserPassRepository';
import { PassEndingRepository } from './PassEndingRepository';

const RUN_PG_TESTS = process.env.RUN_PG_TESTS === 'true';

const AUDIENCE_LIMIT = 10_000;
const SAMPLE_HASH = 'hashed-pw';

type EmailCase = 'lower' | 'upper' | 'padded';
type SubscriptionMatch = 'payer' | 'linked';

interface SubscriberCase {
  name: string;
  accountCase: EmailCase;
  match: SubscriptionMatch;
  subscriptionCase: EmailCase;
}

function inCase(email: string, emailCase: EmailCase): string {
  if (emailCase === 'upper') {
    return email.toUpperCase();
  }
  if (emailCase === 'padded') {
    return `  ${email} `;
  }
  return email;
}

(RUN_PG_TESTS ? describe : describe.skip)(
  'PassEndingRepository audiences against Postgres (integration)',
  () => {
    let handle: CiKnexHandle | undefined;
    let repository: PassEndingRepository | undefined;
    let verified = false;
    const runTag = `${process.pid}-${Date.now()}`;
    const createdUserIds: number[] = [];
    const createdPassIds: number[] = [];
    const createdSubscriptionIds: number[] = [];
    let sequence = 0;

    const db = () => requireVerified(handle, verified).database;
    const repo = () => requireVerified(repository, verified);

    const uniqueEmail = (label: string) =>
      `renewal-${label}-${runTag}-${sequence++}@example.com`;

    const hoursFromNow = (hours: number) =>
      db().raw('now() + make_interval(hours => ?)', [hours]);

    async function createUser(email: string): Promise<number> {
      const [row] = await db()('users')
        .insert({ name: 'renewal-audience-test', email, password: SAMPLE_HASH })
        .returning('id');
      createdUserIds.push(row.id);
      return row.id;
    }

    async function grantPass(
      userId: number,
      kind: PassKind,
      hoursUntilEnd: number
    ): Promise<number> {
      const [row] = await db()('user_passes')
        .insert({
          user_id: userId,
          kind,
          expires_at: hoursFromNow(hoursUntilEnd),
          stripe_payment_intent_id: `pi_renewal_test_${runTag}_${sequence++}`,
        })
        .returning('id');
      createdPassIds.push(row.id);
      return row.id;
    }

    async function subscribe(
      payerEmail: string,
      linkedEmail: string | null,
      active: boolean
    ): Promise<void> {
      const [row] = await db()('subscriptions')
        .insert({
          email: payerEmail,
          linked_email: linkedEmail,
          active,
          payload: JSON.stringify({}),
        })
        .returning('id');
      createdSubscriptionIds.push(row.id);
    }

    async function semesterHolder(
      email: string,
      hoursUntilEnd = 100
    ): Promise<{ userId: number; passId: number }> {
      const userId = await createUser(email);
      const passId = await grantPass(userId, '120d', hoursUntilEnd);
      return { userId, passId };
    }

    async function renewalPassIds(): Promise<number[]> {
      const passes = await repo().getSemesterPassesUpForRenewal(AUDIENCE_LIMIT);
      return passes
        .filter((pass) => createdUserIds.includes(pass.userId))
        .map((pass) => pass.passId)
        .sort((a, b) => a - b);
    }

    async function endingSoonPassIds(windowHours: number): Promise<number[]> {
      const passes = await repo().getPassesEndingSoon(
        windowHours,
        AUDIENCE_LIMIT
      );
      return passes
        .filter((pass) => createdUserIds.includes(pass.userId))
        .map((pass) => pass.passId)
        .sort((a, b) => a - b);
    }

    beforeAll(async () => {
      const opened = await openCiTestDatabase(process.env, openCiKnex);
      handle = opened;
      verified = true;
      repository = new PassEndingRepository(opened.database);
    });

    afterEach(async () => {
      const createdRows =
        createdUserIds.length +
        createdPassIds.length +
        createdSubscriptionIds.length;
      if (createdRows === 0) {
        return;
      }
      const database = db();
      await database('pass_winback_notifications')
        .whereIn('user_id', createdUserIds)
        .del();
      await database('email_preferences')
        .whereIn('user_id', createdUserIds)
        .del();
      await database('user_passes').whereIn('id', createdPassIds).del();
      await database('subscriptions')
        .whereIn('id', createdSubscriptionIds)
        .del();
      await database('users').whereIn('id', createdUserIds).del();
      createdUserIds.length = 0;
      createdPassIds.length = 0;
      createdSubscriptionIds.length = 0;
    });

    afterAll(async () => {
      const opened = handle;
      handle = undefined;
      verified = false;
      repository = undefined;
      await opened?.destroy();
    });

    it.each([167, 25])(
      'selects a Semester Pass ending %i hours from now',
      async (hoursUntilEnd) => {
        const holder = await semesterHolder(
          uniqueEmail('inside'),
          hoursUntilEnd
        );

        expect(await renewalPassIds()).toEqual([holder.passId]);
      }
    );

    it.each([169, 23])(
      'leaves out a Semester Pass ending %i hours from now',
      async (hoursUntilEnd) => {
        const control = await semesterHolder(uniqueEmail('control'));
        await semesterHolder(uniqueEmail('outside'), hoursUntilEnd);

        expect(await renewalPassIds()).toEqual([control.passId]);
      }
    );

    it('leaves out a holder who opted out of marketing email', async () => {
      const control = await semesterHolder(uniqueEmail('control'));
      const optedOut = await semesterHolder(uniqueEmail('opted-out'));
      await db()('email_preferences').insert({
        user_id: optedOut.userId,
        marketing_opt_out: true,
      });

      expect(await renewalPassIds()).toEqual([control.passId]);
    });

    it.each<SubscriberCase>([
      {
        name: 'payer email in the same case',
        accountCase: 'lower',
        match: 'payer',
        subscriptionCase: 'lower',
      },
      {
        name: 'payer email upper-cased on the subscription',
        accountCase: 'lower',
        match: 'payer',
        subscriptionCase: 'upper',
      },
      {
        name: 'account email upper-cased on the user',
        accountCase: 'upper',
        match: 'payer',
        subscriptionCase: 'lower',
      },
      {
        name: 'linked_email in the same case',
        accountCase: 'lower',
        match: 'linked',
        subscriptionCase: 'lower',
      },
      {
        name: 'linked_email upper-cased on the subscription',
        accountCase: 'lower',
        match: 'linked',
        subscriptionCase: 'upper',
      },
      {
        name: 'account email upper-cased, linked_email lower-case',
        accountCase: 'upper',
        match: 'linked',
        subscriptionCase: 'lower',
      },
      {
        name: 'payer email padded with whitespace on the subscription',
        accountCase: 'lower',
        match: 'payer',
        subscriptionCase: 'padded',
      },
      {
        name: 'account email padded with whitespace on the user',
        accountCase: 'padded',
        match: 'payer',
        subscriptionCase: 'lower',
      },
      {
        name: 'linked_email padded with whitespace on the subscription',
        accountCase: 'lower',
        match: 'linked',
        subscriptionCase: 'padded',
      },
    ])(
      'leaves out an active subscriber matched by $name',
      async ({ accountCase, match, subscriptionCase }) => {
        const control = await semesterHolder(uniqueEmail('control'));
        const base = uniqueEmail('subscriber');
        await semesterHolder(inCase(base, accountCase));
        const matchingEmail = inCase(base, subscriptionCase);
        const payerEmail =
          match === 'payer' ? matchingEmail : uniqueEmail('payer');
        const linkedEmail = match === 'linked' ? matchingEmail : null;
        await subscribe(payerEmail, linkedEmail, true);

        expect(await renewalPassIds()).toEqual([control.passId]);
      }
    );

    it('keeps a holder when an active subscription with a NULL linked_email belongs to someone else', async () => {
      const holder = await semesterHolder(uniqueEmail('holder'));
      await subscribe(uniqueEmail('other-payer'), null, true);

      expect(await renewalPassIds()).toEqual([holder.passId]);
    });

    it.each<EmailCase>(['lower', 'upper'])(
      'keeps a holder whose only subscription on their %s-case address is inactive',
      async (subscriptionCase) => {
        const email = uniqueEmail('cancelled');
        const holder = await semesterHolder(email);
        await subscribe(inCase(email, subscriptionCase), null, false);

        expect(await renewalPassIds()).toEqual([holder.passId]);
      }
    );

    it('leaves out a lifetime holder', async () => {
      const control = await semesterHolder(uniqueEmail('control'));
      const lifetime = await semesterHolder(uniqueEmail('lifetime'));
      await db()('users')
        .where('id', lifetime.userId)
        .update({ patreon: true });

      expect(await renewalPassIds()).toEqual([control.passId]);
    });

    it('leaves out a holder whose later pass already extends this one', async () => {
      const control = await semesterHolder(uniqueEmail('control'));
      const extended = await semesterHolder(uniqueEmail('extended'));
      await grantPass(extended.userId, '120d', 3000);

      expect(await renewalPassIds()).toEqual([control.passId]);
    });

    it.each<PassKind>(['24h', '7d'])(
      'leaves out a holder who also has a %s pass running',
      async (kind) => {
        const control = await semesterHolder(uniqueEmail('control'));
        const mixed = await semesterHolder(uniqueEmail('mixed'));
        await grantPass(mixed.userId, kind, 10);

        expect(await renewalPassIds()).toEqual([control.passId]);
      }
    );

    it('refuses a second renewal claim for the same pass and drops it from the audience', async () => {
      const holder = await semesterHolder(uniqueEmail('claimed'));

      const first = await repo().claimNotification(
        holder.userId,
        holder.passId,
        `renewal-token-${runTag}-${sequence++}`,
        'pass_renewal'
      );
      const second = await repo().claimNotification(
        holder.userId,
        holder.passId,
        `renewal-token-${runTag}-${sequence++}`,
        'pass_renewal'
      );

      expect([first, second]).toEqual([true, false]);
      expect(await renewalPassIds()).toEqual([]);
    });

    it.each<[EmailCase, PassKind]>([
      ['upper', '7d'],
      ['padded', '7d'],
      ['upper', '120d'],
      ['padded', '120d'],
    ])(
      'leaves an active subscriber on the %s address out of the %s pass-ending audience too',
      async (subscriptionCase, kind) => {
        const controlId = await createUser(uniqueEmail('ending-control'));
        const controlPassId = await grantPass(controlId, kind, 10);
        const email = uniqueEmail('ending-subscriber');
        const subscriberId = await createUser(email);
        await grantPass(subscriberId, kind, 10);
        await subscribe(inCase(email, subscriptionCase), null, true);

        expect(await endingSoonPassIds(24)).toEqual([controlPassId]);
      }
    );
  }
);

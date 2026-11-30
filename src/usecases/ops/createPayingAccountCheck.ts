import type { Knex } from 'knex';

import TokenRepository from '../../data_layer/TokenRepository';
import UserPassRepository from '../../data_layer/UserPassRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import AuthenticationService from '../../services/AuthenticationService';

export interface PayingCheckAccount {
  userId: number;
  email: string;
  patreon: boolean;
}

export type PayingAccountCheck = (
  account: PayingCheckAccount,
  now: Date
) => Promise<boolean>;

// isPaying reads what applyUserLocals puts in res.locals: lifetime
// (users.patreon), or subscriber, which is an active subscription by the
// getIsSubscriber rule or else an unexpired pass. The same three reads here.
export function createPayingAccountCheck(database: Knex): PayingAccountCheck {
  const auth = new AuthenticationService(
    new TokenRepository(database),
    new UsersRepository(database)
  );
  const passes = new UserPassRepository(database);
  return async (account, now) => {
    if (account.patreon) return true;
    if (await auth.getIsSubscriber(database, account.email)) return true;
    return (await passes.findActive(account.userId, now)) != null;
  };
}

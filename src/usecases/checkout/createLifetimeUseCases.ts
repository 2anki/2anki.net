import type { Knex } from 'knex';
import LifetimeGrantsRepository from '../../data_layer/LifetimeGrantsRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import {
  EndRefundedLifetimeUseCase,
  type LifetimeStripe,
} from './EndRefundedLifetimeUseCase';

export interface LifetimeUseCases {
  grantForPayment: (email: string, paymentIntentId: string) => Promise<number>;
  endRefunded: EndRefundedLifetimeUseCase;
}

export function createLifetimeUseCases(
  stripe: LifetimeStripe,
  database: Knex,
  lifetimePriceIds: () => readonly string[]
): LifetimeUseCases {
  const grants = new LifetimeGrantsRepository(database);
  return {
    grantForPayment: (email, paymentIntentId) =>
      grants.grantForPayment(email, paymentIntentId),
    endRefunded: new EndRefundedLifetimeUseCase(
      stripe,
      new UsersRepository(database),
      grants,
      lifetimePriceIds
    ),
  };
}

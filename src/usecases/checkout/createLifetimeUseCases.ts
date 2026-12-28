import type { Knex } from 'knex';
import LifetimeGrantsRepository from '../../data_layer/LifetimeGrantsRepository';
import RefundedPaymentIntentsRepository from '../../data_layer/RefundedPaymentIntentsRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import {
  EndRefundedLifetimeUseCase,
  type LifetimeStripe,
} from './EndRefundedLifetimeUseCase';
import { GrantLifetimeForCheckoutUseCase } from './GrantLifetimeForCheckoutUseCase';

export interface LifetimeUseCases {
  grantForCheckout: GrantLifetimeForCheckoutUseCase;
  endRefunded: EndRefundedLifetimeUseCase;
}

export function createLifetimeUseCases(
  stripe: LifetimeStripe,
  database: Knex,
  lifetimePriceIds: () => readonly string[]
): LifetimeUseCases {
  const grants = new LifetimeGrantsRepository(database);
  return {
    grantForCheckout: new GrantLifetimeForCheckoutUseCase(
      grants,
      new RefundedPaymentIntentsRepository(database)
    ),
    endRefunded: new EndRefundedLifetimeUseCase(
      stripe,
      new UsersRepository(database),
      grants,
      lifetimePriceIds
    ),
  };
}

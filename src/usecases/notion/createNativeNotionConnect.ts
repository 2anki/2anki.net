import type { Knex } from 'knex';

import { NotionNativeConnectRepository } from '../../data_layer/NotionNativeConnectRepository';
import {
  CompleteNativeNotionConnectUseCase,
  type SealedGrantStore,
} from './CompleteNativeNotionConnectUseCase';
import {
  ReceiveNativeNotionGrantUseCase,
  type SealedGrantExchange,
} from './ReceiveNativeNotionGrantUseCase';
import { StartNativeNotionConnectUseCase } from './StartNativeNotionConnectUseCase';

export interface NativeNotionConnect {
  start: StartNativeNotionConnectUseCase;
  receiveGrant: ReceiveNativeNotionGrantUseCase;
  complete: CompleteNativeNotionConnectUseCase;
}

export function createNativeNotionConnect(
  database: Knex,
  notion: SealedGrantExchange & SealedGrantStore,
  now: () => Date = () => new Date()
): NativeNotionConnect {
  const attempts = new NotionNativeConnectRepository(database);
  return {
    start: new StartNativeNotionConnectUseCase(attempts, now),
    receiveGrant: new ReceiveNativeNotionGrantUseCase(attempts, notion, now),
    complete: new CompleteNativeNotionConnectUseCase(attempts, notion, now),
  };
}

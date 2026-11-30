import { EventsSink } from './EventsSink';
import { EventsRepository } from '../../data_layer/EventsRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { getDatabase } from '../../data_layer';
import { createUsageSettlementStore } from '../../data_layer/createUsageSettlementStore';
import { writeAiUsageRow } from '../../lib/claude/aiCredits/settleUsageOnBoughtCredits';

let sink: EventsSink | null = null;

export const getEventsSink = (): EventsSink => {
  if (sink == null) {
    const usersRepository = new UsersRepository(getDatabase());
    const usageSettlement = createUsageSettlementStore(getDatabase());
    sink = new EventsSink(new EventsRepository(getDatabase()), {
      signupOriginResolver: (userIds) =>
        usersRepository.getSignupOriginsByIds(userIds),
      durableWriter: (row) => writeAiUsageRow(row, usageSettlement),
    });
    sink.start();
  }
  return sink;
};

export const resetEventsSinkForTesting = () => {
  sink?.stop();
  sink = null;
};

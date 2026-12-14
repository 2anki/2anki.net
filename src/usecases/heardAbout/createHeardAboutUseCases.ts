import type { Knex } from 'knex';

import { HeardAboutRepository } from '../../data_layer/HeardAboutRepository';
import {
  AddHeardAboutDetailUseCase,
  AnswerHeardAboutUseCase,
  GetHeardAboutAskUseCase,
} from './HeardAboutUseCases';

export interface HeardAboutUseCases {
  getAsk: GetHeardAboutAskUseCase;
  answer: AnswerHeardAboutUseCase;
  addDetail: AddHeardAboutDetailUseCase;
}

export function createHeardAboutUseCases(database: Knex): HeardAboutUseCases {
  const repository = new HeardAboutRepository(database);
  return {
    getAsk: new GetHeardAboutAskUseCase(repository),
    answer: new AnswerHeardAboutUseCase(repository),
    addDetail: new AddHeardAboutDetailUseCase(repository),
  };
}

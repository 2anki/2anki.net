import type { Knex } from 'knex';

import { HeardAboutRepository } from '../../data_layer/HeardAboutRepository';
import { GetHeardAboutAnswersUseCase } from './GetHeardAboutAnswersUseCase';

export function createGetHeardAboutAnswersUseCase(
  database: Knex
): GetHeardAboutAnswersUseCase {
  return new GetHeardAboutAnswersUseCase(new HeardAboutRepository(database));
}

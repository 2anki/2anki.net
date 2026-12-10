import type { Knex } from 'knex';

import { EventsRepository } from '../../data_layer/EventsRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import { PhotoToFlashcardsUseCase } from './PhotoToFlashcardsUseCase';

export function buildPhotoToFlashcardsUseCase(
  database: Knex
): PhotoToFlashcardsUseCase {
  return new PhotoToFlashcardsUseCase(
    new EventsRepository(database),
    new UsersRepository(database)
  );
}

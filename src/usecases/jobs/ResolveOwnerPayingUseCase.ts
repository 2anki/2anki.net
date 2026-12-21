import type { Knex } from 'knex';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IUserPassRepository } from '../../data_layer/UserPassRepository';
import type AuthenticationService from '../../services/AuthenticationService';

export class ResolveOwnerPayingUseCase {
  constructor(
    private readonly users: Pick<UsersRepository, 'getById'>,
    private readonly auth: Pick<AuthenticationService, 'getIsSubscriber'>,
    private readonly passes: Pick<IUserPassRepository, 'findActive'>,
    private readonly database: Knex
  ) {}

  async execute(owner: string, now: Date): Promise<boolean> {
    const user = await this.users.getById(owner);
    if (user == null) {
      return false;
    }
    if (user.patreon) {
      return true;
    }
    if (
      user.email != null &&
      (await this.auth.getIsSubscriber(this.database, user.email))
    ) {
      return true;
    }
    return (await this.passes.findActive(Number(owner), now)) != null;
  }
}

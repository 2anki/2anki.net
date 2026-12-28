import type { IncomingHttpHeaders } from 'node:http';

import type { IAccountDeletionCodeRepository } from '../../data_layer/AccountDeletionCodeRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type OauthIdentitiesRepository from '../../data_layer/OauthIdentitiesRepository';
import {
  isAppShapedRequest,
  type SessionClient,
} from '../../lib/auth/sessionClient';
import { isRetiredPassword } from '../../lib/User/retiredPassword';
import {
  ACCOUNT_DELETION_CODE_PATTERN,
  accountDeletionCodeHash,
} from './accountDeletionCode';

const LONGEST_PASSWORD = 1024;

export type AccountDeletionProof =
  | { kind: 'password'; password: string }
  | { kind: 'code'; code: string };

export type AccountDeletionProofMethod = 'password' | 'email_code';

export interface UnprovenDeletionRequest {
  token: string;
  headers: IncomingHttpHeaders;
}

export class CheckAccountDeletionProofUseCase {
  constructor(
    private readonly usersRepo: Pick<UsersRepository, 'getById'>,
    private readonly oauthRepo: Pick<
      OauthIdentitiesRepository,
      'hasIdentityForUser'
    >,
    private readonly codesRepo: IAccountDeletionCodeRepository,
    private readonly comparePassword: (
      plain: string,
      hash: string
    ) => Promise<boolean>,
    private readonly sessionClientOf: (
      token: string
    ) => Promise<SessionClient | null>
  ) {}

  // The shipped iOS and Mac app sends no proof. Its sessions are marked at
  // sign-in; a session minted before the mark existed falls back to the shape
  // of the request until it expires.
  async exemptsUnprovenRequest(
    request: UnprovenDeletionRequest
  ): Promise<boolean> {
    const client = await this.sessionClientOf(request.token);
    if (client == null) {
      return isAppShapedRequest(request.headers);
    }
    return client === 'app';
  }

  async methodFor(userId: number): Promise<AccountDeletionProofMethod> {
    const user = await this.usersRepo.getById(String(userId));
    if (user == null || isRetiredPassword(user.password)) {
      return 'email_code';
    }
    const signsInWithProvider = await this.oauthRepo.hasIdentityForUser(userId);
    return signsInWithProvider ? 'email_code' : 'password';
  }

  async verify(userId: number, proof: AccountDeletionProof): Promise<boolean> {
    if (proof.kind === 'code') {
      if (!ACCOUNT_DELETION_CODE_PATTERN.test(proof.code)) {
        return false;
      }
      return this.codesRepo.useLiveCode(
        userId,
        accountDeletionCodeHash(userId, proof.code),
        new Date()
      );
    }
    if (proof.password.length > LONGEST_PASSWORD) {
      return false;
    }
    const user = await this.usersRepo.getById(String(userId));
    if (user == null || typeof user.password !== 'string') {
      return false;
    }
    return this.comparePassword(proof.password, user.password);
  }
}

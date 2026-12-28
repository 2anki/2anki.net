import type { IncomingHttpHeaders } from 'node:http';

import type { IAccountDeletionCodeRepository } from '../../data_layer/AccountDeletionCodeRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type OauthIdentitiesRepository from '../../data_layer/OauthIdentitiesRepository';
import {
  isAppShapedRequest,
  type SessionMark,
} from '../../lib/auth/sessionClient';
import { isRetiredPassword } from '../../lib/User/retiredPassword';
import {
  ACCOUNT_DELETION_CODE_PATTERN,
  accountDeletionCodeHash,
} from './accountDeletionCode';

const LONGEST_PASSWORD = 1024;

export const UNMARKED_SESSION_CUTOFF = new Date('2027-01-15T00:00:00Z');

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
    private readonly sessionMarkOf: (
      token: string
    ) => Promise<SessionMark | null>
  ) {}

  // The shipped iOS and Mac app sends no proof. Its sessions are marked at
  // sign-in. A session minted before the mark existed carries no claim, so
  // until those expire an app-shaped request on one issued before the cutoff
  // is let through; every session minted since is marked.
  async exemptsUnprovenRequest(
    request: UnprovenDeletionRequest
  ): Promise<boolean> {
    const mark = await this.sessionMarkOf(request.token);
    if (mark == null) {
      return false;
    }
    if (mark.client != null) {
      return mark.client === 'app';
    }
    return (
      mark.issuedAt != null &&
      mark.issuedAt < UNMARKED_SESSION_CUTOFF &&
      isAppShapedRequest(request.headers)
    );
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

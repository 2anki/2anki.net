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

export const MARKED_SESSIONS_MIGRATION =
  '20261228160000_create_account_deletion_codes.js';

export const OLD_BUILD_CUTOVER_MARGIN_MS = 24 * 60 * 60 * 1000;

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
    ) => Promise<SessionMark | null>,
    private readonly readMarkedSessionsSince: () => Promise<Date | null>
  ) {}

  private markedSessionsSince: Date | null = null;

  // The shipped iOS and Mac app sends no proof. Its sessions are marked at
  // sign-in. A session minted before the mark existed carries no claim, so
  // until those expire an app-shaped request on one is let through, but only
  // when it was issued before the migration that shipped with the mark ran,
  // plus a margin: the migration runs as the new build boots, while the old
  // build is still serving and still minting unmarked sessions.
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
    if (mark.issuedAt == null || !isAppShapedRequest(request.headers)) {
      return false;
    }
    this.markedSessionsSince ??= await this.readMarkedSessionsSince();
    return (
      this.markedSessionsSince != null &&
      mark.issuedAt.getTime() <
        this.markedSessionsSince.getTime() + OLD_BUILD_CUTOVER_MARGIN_MS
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

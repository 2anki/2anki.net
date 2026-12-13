import type { AddressProofMethod } from '../../lib/auth/addressProofMethods';

export interface PlanUnlockAccounts {
  getById(
    id: string
  ): Promise<{ email: string; email_verified: boolean | number } | undefined>;
}

export type PlanUnlockState =
  | { locked: false }
  | { locked: true; email: string; methods: AddressProofMethod[] };

const NOT_LOCKED: PlanUnlockState = { locked: false };

export class GetPlanUnlockUseCase {
  constructor(
    private readonly accounts: PlanUnlockAccounts,
    private readonly isLockedOutOfPlan: (email: string) => Promise<boolean>,
    private readonly proofMethods: () => AddressProofMethod[]
  ) {}

  async execute(owner: number): Promise<PlanUnlockState> {
    const account = await this.accounts.getById(String(owner));
    if (account?.email == null || Boolean(account.email_verified)) {
      return NOT_LOCKED;
    }
    if (!(await this.isLockedOutOfPlan(account.email))) {
      return NOT_LOCKED;
    }
    return {
      locked: true,
      email: account.email,
      methods: this.proofMethods(),
    };
  }
}

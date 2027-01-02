export const OPS_OWNER_EMAIL = 'alexander@alemayhu.com';

export interface OpsOwnerAccount {
  email: string | null | undefined;
  email_verified: boolean | number | null | undefined;
}

export function isOpsOwner(
  account: OpsOwnerAccount | null | undefined
): boolean {
  if (account == null) return false;
  const confirmed =
    account.email_verified === true || account.email_verified === 1;
  return confirmed && account.email?.toLowerCase() === OPS_OWNER_EMAIL;
}

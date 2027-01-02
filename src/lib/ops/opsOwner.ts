export const OPS_OWNER_EMAIL = 'alexander@alemayhu.com';

export function isOpsOwnerEmail(email: string | null | undefined): boolean {
  return email?.toLowerCase() === OPS_OWNER_EMAIL;
}

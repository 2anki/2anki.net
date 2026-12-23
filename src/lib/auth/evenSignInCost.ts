import { earlierHashOf, isRetiredPassword } from '../User/retiredPassword';

export const DUMMY_PASSWORD_HASH =
  '$2b$12$U9pYCN45NZP3JAp5AQwWROmj1fudJHRUEETnc6MG60yIlyRPOWx9K';

const BCRYPTJS_HASHES_ONLY_AT_LENGTH = 60;

function compareHashesAgainst(stored: unknown): boolean {
  return (
    typeof stored === 'string' &&
    stored.length === BCRYPTJS_HASHES_ONLY_AT_LENGTH
  );
}

export function failedSignInComparesAStoredHash(stored: unknown): boolean {
  if (isRetiredPassword(stored)) {
    return compareHashesAgainst(earlierHashOf(stored));
  }
  return compareHashesAgainst(stored);
}

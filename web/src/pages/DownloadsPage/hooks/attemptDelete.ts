import { NOT_FOUND, UNAUTHORIZED } from '../../../lib/backend/http';
import { reportClientError } from '../../../lib/reportClientError';

export type DeleteOutcome =
  | { kind: 'deleted' }
  | { kind: 'signedOut'; error: unknown }
  | { kind: 'failed' };

export type DeleteResult = DeleteOutcome['kind'] | 'skipped';

const statusOf = (error: unknown): unknown =>
  (error as { status?: unknown } | undefined)?.status;

export async function attemptDelete(
  remove: () => Promise<void>
): Promise<DeleteOutcome> {
  try {
    await remove();
    return { kind: 'deleted' };
  } catch (error) {
    const status = statusOf(error);
    if (status === NOT_FOUND) {
      return { kind: 'deleted' };
    }
    if (status === UNAUTHORIZED) {
      return { kind: 'signedOut', error };
    }
    reportClientError(error);
    return { kind: 'failed' };
  }
}

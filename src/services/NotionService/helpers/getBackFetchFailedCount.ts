import { toConversionReport } from './toConversionReport';

const BACK_FETCH_FAILED = 'back_fetch_failed';

/**
 * Number of answers Notion did not send during a conversion (a timeout or a
 * network error), from the stored report. Served on the polled jobs list so
 * the Downloads row can say a convert-again picks them up, instead of telling
 * the person the toggles are empty. Null or malformed reads as 0.
 */
export function getBackFetchFailedCount(storedReport: unknown): number {
  const report = toConversionReport(storedReport);
  if (report == null) {
    return 0;
  }
  return report.entries
    .filter((entry) => entry.reason_code === BACK_FETCH_FAILED)
    .reduce((sum, entry) => sum + entry.count, 0);
}

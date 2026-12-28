import type Jobs from '../data_layer/public/Jobs';
import type { RescueCandidate } from './RescueCandidate';

/**
 * API response shape for a job. Extends the DB row with fields computed
 * server-side (restartable, download_key, upload_id, empty_back_count) that are
 * not stored columns, so kanel can regenerate Jobs freely. conversion_report is
 * omitted: the polled jobs list never carries it, the report is fetched lazily
 * per job (#4211). started_at is omitted: it times a run for the ops pages and
 * no client reads it.
 */
export default interface JobResponse extends Omit<
  Jobs,
  'conversion_report' | 'started_at'
> {
  restartable: boolean;
  download_key: string | null;
  upload_id: number | null;
  empty_back_count: number;
  cherry_skipped_count?: number;
  back_fetch_failed_count?: number;
  // Set only on a failed empty Notion conversion that can still be cut into
  // cards; the Downloads row offers each with its sample.
  rescue_candidates?: RescueCandidate[];
}

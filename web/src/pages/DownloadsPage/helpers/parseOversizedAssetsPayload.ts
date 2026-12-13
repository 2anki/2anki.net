import type JobResponse from '@server/types/JobResponse';
import { parseDroppedAssetsPayload } from './parseDroppedAssetsPayload';

export function parseOversizedAssetsPayload(job: JobResponse): number {
  const droppedAssets = parseDroppedAssetsPayload(job);
  if (droppedAssets == null || job.job_reason_failure == null) return 0;
  const parsed: unknown = JSON.parse(job.job_reason_failure);
  const oversizedAssets = Number(
    (parsed as { oversized_assets?: unknown }).oversized_assets
  );
  if (!Number.isInteger(oversizedAssets) || oversizedAssets <= 0) return 0;
  return Math.min(oversizedAssets, droppedAssets);
}

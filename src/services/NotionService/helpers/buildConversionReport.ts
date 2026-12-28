import type { ConversionTruncation } from './conversionTruncation';

/**
 * Per-conversion accounting persisted on jobs.conversion_report (#4211).
 * Entries aggregate by reason, so cardinality is bounded by Notion's block
 * vocabulary; MAX_REPORT_ENTRIES guards a crafted export with thousands of
 * distinct types — past the cap, known reasons keep counting, new ones are
 * only tallied in omitted_entry_count. reason_code is the stable key the web
 * report renders (localized) from; human_reason is the English fallback for
 * ops reading the raw row.
 */
export interface ConversionReportEntry {
  stage: 'block' | 'media' | 'card' | 'output';
  reason_code: string;
  human_reason: string;
  count: number;
}

export interface ConversionReport {
  summary: {
    blocks_seen: number;
    cards_created: number;
    blocks_skipped: number;
  };
  entries: ConversionReportEntry[];
  truncated?: boolean;
  omitted_entry_count?: number;
}

export interface ConversionReportInput {
  blocksSeen: number;
  cardsCreated: number;
  emptyBackCount: number;
  backFetchFailedCount?: number;
  cherrySkippedCount?: number;
  droppedImageAssetCount?: number;
  droppedAudioAssetCount?: number;
  droppedFileAssetCount?: number;
  oversizedAssetCount?: number;
  forbiddenBlockCount: number;
  unsupportedBlockTypeCounts?: Map<string, number>;
  truncation?: ConversionTruncation;
  apkgSizeMegabytes?: number;
  duplicateGuidCount?: number;
  rowPagesSkipped?: number;
}

export const MAX_REPORT_ENTRIES = 50;

// AnkiWeb refuses to sync a package over 100 MB (see apkgOversizeWarning.ts,
// which flags the same limit on the one-shot upload response path — this
// mirrors it for the persisted job-based conversion report).
const APKG_SYNC_LIMIT_MB = 100;

export function buildConversionReport(
  input: ConversionReportInput
): ConversionReport {
  const entries: ConversionReportEntry[] = [];
  let omitted = 0;

  const push = (entry: ConversionReportEntry) => {
    // A missing counter counts as zero — a report entry without a positive
    // count is noise.
    if ((entry.count ?? 0) <= 0) {
      return;
    }
    if (entries.length >= MAX_REPORT_ENTRIES) {
      omitted += entry.count;
      return;
    }
    entries.push(entry);
  };

  push({
    stage: 'block',
    reason_code: 'blocks_forbidden',
    human_reason: 'Blocks in parts of the page that are not shared',
    count: input.forbiddenBlockCount,
  });
  push({
    stage: 'card',
    reason_code: 'empty_back',
    human_reason: 'Cards whose back came out empty',
    count: input.emptyBackCount,
  });
  push({
    stage: 'card',
    reason_code: 'back_fetch_failed',
    human_reason: "Answers that couldn't be loaded from Notion",
    count: input.backFetchFailedCount ?? 0,
  });
  push({
    stage: 'card',
    reason_code: 'cherry_skipped',
    human_reason:
      'Toggles left out because Cherry-pick is on and they are not marked with a cherry',
    count: input.cherrySkippedCount ?? 0,
  });
  push({
    stage: 'media',
    reason_code: 'assets_dropped:image',
    human_reason: 'Images that could not be downloaded',
    count: input.droppedImageAssetCount ?? 0,
  });
  push({
    stage: 'media',
    reason_code: 'assets_dropped:audio',
    human_reason: 'Audio that could not be downloaded',
    count: input.droppedAudioAssetCount ?? 0,
  });
  push({
    stage: 'media',
    reason_code: 'assets_dropped:file',
    human_reason: 'Files that could not be downloaded',
    count: input.droppedFileAssetCount ?? 0,
  });
  push({
    stage: 'media',
    reason_code: 'assets_too_large',
    human_reason:
      'Images, audio, video and files over the download size or time limit',
    count: input.oversizedAssetCount ?? 0,
  });
  push({
    stage: 'card',
    reason_code: 'duplicate_guid',
    human_reason:
      'Cards that repeat the question of another card in the same deck, so Anki keeps only the first',
    count: input.duplicateGuidCount ?? 0,
  });
  if (input.truncation != null) {
    push({
      stage: 'output',
      reason_code: 'truncated',
      human_reason: 'The conversion stopped before the end of the page',
      count: 1,
    });
  }
  push({
    stage: 'output',
    reason_code: 'row_pages_skipped',
    human_reason:
      'Database rows left out because the conversion hit its row limit',
    count: input.rowPagesSkipped ?? 0,
  });
  if (
    input.apkgSizeMegabytes != null &&
    input.apkgSizeMegabytes > APKG_SYNC_LIMIT_MB
  ) {
    push({
      stage: 'output',
      reason_code: 'oversized_package',
      human_reason: `The package is ${input.apkgSizeMegabytes.toFixed(1)} MB, over AnkiWeb's 100 MB sync limit`,
      count: 1,
    });
  }
  for (const [type, count] of input.unsupportedBlockTypeCounts ?? new Map()) {
    push({
      stage: 'block',
      reason_code: `unsupported_block:${type}`,
      human_reason: `Blocks of a type that cannot become cards yet (${type})`,
      count,
    });
  }

  const blocksSkipped = entries
    .filter((entry) => entry.stage !== 'output')
    .reduce((sum, entry) => sum + entry.count, 0);

  const report: ConversionReport = {
    summary: {
      blocks_seen: input.blocksSeen ?? 0,
      cards_created: input.cardsCreated ?? 0,
      blocks_skipped: blocksSkipped + omitted,
    },
    entries,
  };
  if (omitted > 0) {
    report.truncated = true;
    report.omitted_entry_count = omitted;
  }
  return report;
}

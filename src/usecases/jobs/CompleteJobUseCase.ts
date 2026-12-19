import type { JobCompletionStore } from '../../data_layer/createJobCompletionStore';
import type { ConversionReport } from '../../services/NotionService/helpers/buildConversionReport';
import {
  buildMonthlyLimitPartialPayload,
  buildNotionConversionSignalPayload,
  ConversionTruncation,
  GuessedColumnMapping,
  MonthlyLimitPartial,
  ResolvedDatabasePath,
} from '../../services/NotionService/helpers/conversionTruncation';

export type CompleteJobOutcome =
  | 'completed'
  | 'cancelled'
  | 'deleted'
  | 'already_done';

export class CompleteJobUseCase {
  constructor(private readonly completionStore: JobCompletionStore) {}

  async execute(
    jobId: string,
    owner: string,
    cardCount = 0,
    truncation?: ConversionTruncation,
    droppedAssetCount = 0,
    guessedColumns?: GuessedColumnMapping,
    monthlyLimitPartial?: MonthlyLimitPartial,
    resolvedDatabasePath?: ResolvedDatabasePath,
    unsupportedBlocks?: Record<string, number>,
    structureRescuedRule?: string,
    forbiddenBlockCount = 0,
    conversionReport?: ConversionReport,
    oversizedAssetCount = 0
  ): Promise<CompleteJobOutcome> {
    const signalPayload =
      monthlyLimitPartial != null
        ? buildMonthlyLimitPartialPayload(monthlyLimitPartial)
        : buildNotionConversionSignalPayload(
            truncation,
            droppedAssetCount,
            guessedColumns,
            resolvedDatabasePath,
            unsupportedBlocks,
            structureRescuedRule,
            forbiddenBlockCount,
            oversizedAssetCount
          );

    const completed = await this.completionStore.completeAndCountCards(
      jobId,
      owner,
      { cardCount, description: signalPayload, conversionReport }
    );
    if (completed != null) {
      return 'completed';
    }

    const current = await this.completionStore.findJob(jobId, owner);
    if (current == null) {
      return 'deleted';
    }
    return current.status === 'cancelled' ? 'cancelled' : 'already_done';
  }
}

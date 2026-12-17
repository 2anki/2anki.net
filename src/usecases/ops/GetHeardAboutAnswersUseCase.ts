import type { IHeardAboutReportRepository } from '../../data_layer/HeardAboutRepository';
import type { HeardAboutAnswersResponse } from '../../types/ops/HeardAbout';

const NOTES_LIMIT = 200;

export class GetHeardAboutAnswersUseCase {
  constructor(
    private readonly repository: IHeardAboutReportRepository,
    private readonly now: () => Date = () => new Date()
  ) {}

  async execute(): Promise<HeardAboutAnswersResponse> {
    const [counts, notes] = await Promise.all([
      this.repository.countByMonthAndCountry(),
      this.repository.listNotes(NOTES_LIMIT),
    ]);
    return {
      counts: counts.map((row) => ({ ...row, count: Number(row.count) })),
      notes,
      as_of: this.now().toISOString(),
    };
  }
}

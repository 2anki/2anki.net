import type { IHeardAboutRepository } from '../../data_layer/HeardAboutRepository';
import { track } from '../../services/events/track';
import type { HeardAboutSource } from './heardAboutSources';

const DAY_MS = 24 * 60 * 60 * 1000;
export const NEW_ACCOUNT_WINDOW_MS = 30 * DAY_MS;

export class GetHeardAboutAskUseCase {
  constructor(
    private readonly repository: IHeardAboutRepository,
    private readonly now: () => Date = () => new Date()
  ) {}

  async execute(owner: number): Promise<boolean> {
    const context = await this.repository.findAskContext(owner);
    if (context?.accountCreatedAt == null || context.alreadyAsked) {
      return false;
    }
    const accountAgeMs =
      this.now().getTime() - context.accountCreatedAt.getTime();
    return accountAgeMs <= NEW_ACCOUNT_WINDOW_MS;
  }
}

export class AnswerHeardAboutUseCase {
  constructor(private readonly repository: IHeardAboutRepository) {}

  async execute(owner: number, source: HeardAboutSource | null): Promise<void> {
    const recorded = await this.repository.recordFirst(owner, source);
    if (!recorded) return;
    if (source == null) {
      track('heard_about_dismissed', { userId: owner });
    } else {
      track('heard_about_answered', { userId: owner, props: { source } });
    }
  }
}

export class AddHeardAboutDetailUseCase {
  constructor(private readonly repository: IHeardAboutRepository) {}

  async execute(owner: number, detail: string): Promise<void> {
    await this.repository.addDetailOnce(owner, detail);
  }
}

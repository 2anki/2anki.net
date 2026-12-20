import type { IWeeklyOpsEmailClaims } from '../../data_layer/WeeklyOpsEmailRepository';
import { isoWeekStartUtcMs } from '../../services/ops/BusinessMetricsService';
import {
  type NextStepRule,
  renderWeeklyOpsEmail,
  type WeeklyOpsEmail,
  type WeeklyOpsFigures,
} from '../../services/ops/weeklyOpsReport';

const errorCodeOf = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return 'unknown error';
  }
  const { code } = error as { code?: unknown };
  return typeof code === 'string' ? `${error.name} ${code}` : error.name;
};

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;

export const WEEKLY_OPS_SEND_HOUR_UTC = 6;

export type WeeklyOpsEmailOutcome =
  | { status: 'too_early'; week: string }
  | { status: 'already_sent'; week: string }
  | { status: 'sent'; week: string; rule: NextStepRule }
  | { status: 'send_failed'; week: string; error: string };

export interface SendWeeklyOpsEmailDeps {
  claims: IWeeklyOpsEmailClaims;
  figures: { collect(weekStart: Date): Promise<WeeklyOpsFigures> };
  send(subject: string, body: string): Promise<void>;
}

export class SendWeeklyOpsEmailUseCase {
  constructor(private readonly deps: SendWeeklyOpsEmailDeps) {}

  async execute(now: Date): Promise<WeeklyOpsEmailOutcome> {
    const currentWeekStartMs = isoWeekStartUtcMs(now.getTime());
    const weekStart = new Date(currentWeekStartMs - WEEK_MS);
    const week = weekStart.toISOString().slice(0, 10);
    if (
      now.getTime() <
      currentWeekStartMs + WEEKLY_OPS_SEND_HOUR_UTC * HOUR_MS
    ) {
      return { status: 'too_early', week };
    }

    const claimId = await this.deps.claims.claim(week, now);
    if (claimId == null) {
      return { status: 'already_sent', week };
    }

    let email: WeeklyOpsEmail;
    try {
      email = renderWeeklyOpsEmail(await this.deps.figures.collect(weekStart));
    } catch (error) {
      await this.deps.claims.release(claimId);
      throw error;
    }

    try {
      await this.deps.send(email.subject, email.body);
    } catch (error) {
      return { status: 'send_failed', week, error: errorCodeOf(error) };
    }
    return { status: 'sent', week, rule: email.nextStep.rule };
  }
}

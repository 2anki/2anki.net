import type {
  SendWeeklyOpsEmailUseCase,
  WeeklyOpsEmailOutcome,
} from '../../../usecases/ops/SendWeeklyOpsEmailUseCase';

export const WEEKLY_OPS_EMAIL_INTERVAL_MS = 60 * 60 * 1000;

export function describeWeeklyOpsOutcome(
  outcome: WeeklyOpsEmailOutcome
): string {
  if (outcome.status === 'sent') {
    return `[weekly-ops] sent week=${outcome.week} next_step="${outcome.nextStep}"`;
  }
  return `[weekly-ops] ${outcome.status} week=${outcome.week}`;
}

export const scheduleWeeklyOpsEmail = (
  useCase: Pick<SendWeeklyOpsEmailUseCase, 'execute'>,
  options: {
    log?: (line: string) => void;
    setIntervalFn?: typeof setInterval;
  } = {}
): NodeJS.Timeout => {
  const log = options.log ?? ((line: string) => console.info(line));
  const setIntervalFn = options.setIntervalFn ?? setInterval;

  const tick = async () => {
    try {
      const outcome = await useCase.execute(new Date());
      if (outcome.status === 'sent') {
        log(describeWeeklyOpsOutcome(outcome));
      }
    } catch (error) {
      console.error('[weekly-ops] send failed:', error);
    }
  };

  void tick();
  const handle = setIntervalFn(tick, WEEKLY_OPS_EMAIL_INTERVAL_MS);
  handle.unref();
  log(
    `[weekly-ops] scheduled every ${WEEKLY_OPS_EMAIL_INTERVAL_MS / 60_000} min`
  );
  return handle;
};

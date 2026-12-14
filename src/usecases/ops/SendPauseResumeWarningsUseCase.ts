import type {
  IPauseResumeWarningRepository,
  PausedSubscriptionRow,
} from '../../data_layer/PauseResumeWarningRepository';
import type {
  IEmailService,
  ResumePrice,
} from '../../services/EmailService/EmailService';

const WARNING_WINDOW_DAYS = 3;

const STRIPE_ZERO_DECIMAL_CURRENCIES = new Set([
  'bif',
  'clp',
  'djf',
  'gnf',
  'jpy',
  'kmf',
  'krw',
  'mga',
  'pyg',
  'rwf',
  'vnd',
  'vuv',
  'xaf',
  'xof',
  'xpf',
]);

interface StripePlan {
  amount?: number | null;
  currency?: string | null;
  interval?: string | null;
  interval_count?: number | null;
}

interface ParsedPause {
  resumesAtSeconds: number;
  plan: StripePlan | null;
}

function parsePayload(payload: unknown): ParsedPause | null {
  let parsed: unknown = payload;
  if (typeof payload === 'string') {
    try {
      parsed = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  const subscription = parsed as {
    pause_collection?: { resumes_at?: number | null } | null;
    plan?: StripePlan | null;
  } | null;
  const resumesAt = subscription?.pause_collection?.resumes_at;
  if (resumesAt == null) {
    return null;
  }
  return {
    resumesAtSeconds: resumesAt,
    plan: subscription?.plan ?? null,
  };
}

export function formatAmount(
  amountMinor: number | null,
  currency: string
): string | null {
  if (amountMinor == null) {
    return null;
  }
  const code = currency.toLowerCase();
  const major = STRIPE_ZERO_DECIMAL_CURRENCIES.has(code)
    ? amountMinor
    : amountMinor / 100;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code.toUpperCase(),
    }).format(major);
  } catch {
    return null;
  }
}

function billingInterval(plan: StripePlan): ResumePrice['interval'] | null {
  if ((plan.interval_count ?? 1) !== 1) {
    return null;
  }
  if (plan.interval === 'month' || plan.interval === 'year') {
    return plan.interval;
  }
  return null;
}

function resumePrice(plan: StripePlan | null): ResumePrice | null {
  if (plan == null) {
    return null;
  }
  const amount = formatAmount(plan.amount ?? null, plan.currency ?? 'usd');
  const interval = billingInterval(plan);
  if (amount == null || interval == null) {
    return null;
  }
  return { amount, interval };
}

export class SendPauseResumeWarningsUseCase {
  constructor(
    private readonly repository: IPauseResumeWarningRepository,
    private readonly emailService: IEmailService
  ) {}

  async execute(now: Date = new Date()): Promise<{ count: number }> {
    const fromSeconds = Math.floor(now.getTime() / 1000);
    const toSeconds = fromSeconds + WARNING_WINDOW_DAYS * 24 * 60 * 60;

    const rows = await this.repository.findPausedResumingBetween(
      fromSeconds,
      toSeconds
    );

    let count = 0;
    for (const row of rows) {
      const sent = await this.sendWarning(row);
      if (sent) count += 1;
    }
    return { count };
  }

  private async sendWarning(row: PausedSubscriptionRow): Promise<boolean> {
    const pause = parsePayload(row.payload);
    if (pause == null) {
      return false;
    }
    const resumesAt = new Date(pause.resumesAtSeconds * 1000);
    const recipient = row.linked_email ?? row.email;
    if (!(await this.repository.claimNotice(recipient, resumesAt))) {
      return false;
    }

    const price = resumePrice(pause.plan);
    try {
      await this.emailService.sendSubscriptionResumingSoonEmail(
        recipient,
        resumesAt,
        price
      );
      console.info(
        `[pause-resume-warnings] sent a warning, billing interval: ${price?.interval ?? 'unknown'}`
      );
      return true;
    } catch (error) {
      console.error(
        '[pause-resume-warnings] failed to send a warning:',
        error instanceof Error ? error.message : 'unknown error'
      );
      await this.releaseClaim(recipient, resumesAt);
      return false;
    }
  }

  // A knex error inlines its bindings into the message, so it would put the
  // recipient email in the log. Only a fixed string goes out.
  private async releaseClaim(
    recipient: string,
    resumesAt: Date
  ): Promise<void> {
    try {
      await this.repository.releaseNotice(recipient, resumesAt);
    } catch {
      console.error(
        '[pause-resume-warnings] failed to release a claim; that warning will not be retried'
      );
    }
  }
}

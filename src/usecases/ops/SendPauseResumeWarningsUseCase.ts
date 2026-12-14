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

const STRIPE_THREE_DECIMAL_CURRENCIES = new Set([
  'bhd',
  'jod',
  'kwd',
  'omr',
  'tnd',
]);

interface StripePlan {
  amount?: unknown;
  currency?: string | null;
  interval?: string | null;
  interval_count?: number | null;
}

interface StripeSubscription {
  pause_collection?: { resumes_at?: number | null } | null;
  plan?: StripePlan | null;
  currency?: string | null;
  quantity?: number | null;
  discount?: unknown;
  discounts?: unknown[] | null;
}

interface ParsedPause {
  resumesAtSeconds: number;
  plan: StripePlan | null;
  chargedAsListed: boolean;
}

function isChargedAsListed(subscription: StripeSubscription): boolean {
  const plan = subscription.plan;
  if (
    subscription.currency != null &&
    subscription.currency.toLowerCase() !== plan?.currency?.toLowerCase()
  ) {
    return false;
  }
  if (subscription.quantity != null && subscription.quantity !== 1) {
    return false;
  }
  if (subscription.discount != null) {
    return false;
  }
  return (subscription.discounts ?? []).length === 0;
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
  const subscription = parsed as StripeSubscription | null;
  const resumesAt = subscription?.pause_collection?.resumes_at;
  if (subscription == null || resumesAt == null) {
    return null;
  }
  return {
    resumesAtSeconds: resumesAt,
    plan: subscription.plan ?? null,
    chargedAsListed: isChargedAsListed(subscription),
  };
}

export function formatAmount(
  amountMinor: unknown,
  currency: string | null
): string | null {
  if (
    typeof amountMinor !== 'number' ||
    !Number.isFinite(amountMinor) ||
    currency == null
  ) {
    return null;
  }
  const code = currency.toLowerCase();
  if (STRIPE_THREE_DECIMAL_CURRENCIES.has(code)) {
    return null;
  }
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

function resumePrice(pause: ParsedPause): ResumePrice | null {
  const plan = pause.plan;
  if (plan == null || !pause.chargedAsListed) {
    return null;
  }
  const amount = formatAmount(plan.amount, plan.currency ?? null);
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

    const price = resumePrice(pause);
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

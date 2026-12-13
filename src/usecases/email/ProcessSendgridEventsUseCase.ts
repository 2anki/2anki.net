import {
  DuplicateSuppressionEventError,
  ISuppressionEventsRepository,
  SuppressionEventType,
} from '../../data_layer/SuppressionEventsRepository';
import { emailHash } from '../../lib/emailHash';
import { EMAIL_CATEGORIES } from '../../services/EmailService/constants';
import { track } from '../../services/events/track';

const TRACKED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'bounce',
  'dropped',
  'spamreport',
  'blocked',
  'deferred',
  'delivered',
  'unsubscribe',
]);

export interface SendgridEvent {
  email?: unknown;
  event?: unknown;
  sg_event_id?: unknown;
  timestamp?: unknown;
  category?: unknown;
  type?: unknown;
}

export interface ProcessSendgridEventsResult {
  recorded: number;
  skipped: number;
  duplicates: number;
  categories: Record<string, Record<string, number>>;
}

const OUR_CATEGORIES: ReadonlySet<string> = new Set(
  Object.values(EMAIL_CATEGORIES)
);

export class SendgridEventProcessingError extends Error {
  constructor(
    readonly cause: unknown,
    readonly partial: ProcessSendgridEventsResult
  ) {
    super('Failed to process sendgrid events');
    this.name = 'SendgridEventProcessingError';
  }
}

function isTrackedEvent(value: unknown): value is SuppressionEventType {
  return typeof value === 'string' && TRACKED_EVENT_TYPES.has(value);
}

function isOurCategory(value: unknown): value is string {
  return typeof value === 'string' && OUR_CATEGORIES.has(value);
}

function ourCategory(value: unknown): string | null {
  if (Array.isArray(value)) {
    return value.find(isOurCategory) ?? null;
  }
  return isOurCategory(value) ? value : null;
}

function storedEventType(event: SuppressionEventType, type: unknown) {
  if (event === 'bounce' && type === 'blocked') {
    return 'blocked';
  }
  return event;
}

function toEventDate(timestamp: unknown): Date {
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
    return new Date(timestamp * 1000);
  }
  return new Date();
}

export class ProcessSendgridEventsUseCase {
  constructor(private readonly repository: ISuppressionEventsRepository) {}

  async execute(events: SendgridEvent[]): Promise<ProcessSendgridEventsResult> {
    const result: ProcessSendgridEventsResult = {
      recorded: 0,
      skipped: 0,
      duplicates: 0,
      categories: {},
    };

    let fatalError: unknown = null;

    for (const event of events) {
      const email = event.email;
      const sgEventId = event.sg_event_id;
      const hasIdentity =
        typeof email === 'string' &&
        email.length > 0 &&
        typeof sgEventId === 'string' &&
        sgEventId.length > 0;
      const category = ourCategory(event.category);
      if (!hasIdentity || !isTrackedEvent(event.event) || category == null) {
        result.skipped += 1;
        continue;
      }

      const eventType = storedEventType(event.event, event.type);
      try {
        await this.repository.record({
          emailHash: emailHash(email),
          eventType,
          sgEventId,
          eventAt: toEventDate(event.timestamp),
        });
        result.recorded += 1;
        const byEventType = (result.categories[category] ??= {});
        byEventType[eventType] = (byEventType[eventType] ?? 0) + 1;
        track('email_delivery_event', {
          props: { category, event_type: eventType },
        });
      } catch (err) {
        if (err instanceof DuplicateSuppressionEventError) {
          result.duplicates += 1;
          continue;
        }
        fatalError = err;
        break;
      }
    }

    if (fatalError != null) {
      throw new SendgridEventProcessingError(fatalError, result);
    }

    return result;
  }
}

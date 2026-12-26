export const ERROR_EMAIL_WINDOW_MS = 10 * 60 * 1000;
export const ERROR_EMAIL_HOURLY_CEILING = 20;
const MAX_TRACKED_SIGNATURES = 500;

const ONE_HOUR_MS = 60 * 60 * 1000;
const MAX_SIGNATURE_MESSAGE_LENGTH = 200;

export type ErrorEmailVerdict = 'send' | 'same-signature' | 'hourly-ceiling';

export function errorEmailSignature(
  errorName: string,
  message: string
): string {
  const normalizedMessage = message
    .replaceAll(/[0-9a-f]{8,}(?:-[0-9a-f]{4,})*/gi, '#')
    .replaceAll(/\d+/g, '#')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SIGNATURE_MESSAGE_LENGTH);
  return `${errorName}:${normalizedMessage}`;
}

export class ErrorEmailThrottle {
  private readonly lastSentAt = new Map<string, number>();

  private sentInLastHour: number[] = [];

  constructor(private readonly now: () => number = () => Date.now()) {}

  check(signature: string): ErrorEmailVerdict {
    const now = this.now();
    this.forgetExpired(now);

    const lastSent = this.lastSentAt.get(signature);
    if (lastSent != null && now - lastSent < ERROR_EMAIL_WINDOW_MS) {
      return 'same-signature';
    }
    if (this.sentInLastHour.length >= ERROR_EMAIL_HOURLY_CEILING) {
      return 'hourly-ceiling';
    }

    this.remember(signature, now);
    this.sentInLastHour.push(now);
    return 'send';
  }

  get trackedSignatureCount(): number {
    return this.lastSentAt.size;
  }

  clear(): void {
    this.lastSentAt.clear();
    this.sentInLastHour = [];
  }

  private forgetExpired(now: number): void {
    this.sentInLastHour = this.sentInLastHour.filter(
      (sentAt) => now - sentAt < ONE_HOUR_MS
    );
    for (const [signature, sentAt] of this.lastSentAt) {
      if (now - sentAt < ERROR_EMAIL_WINDOW_MS) break;
      this.lastSentAt.delete(signature);
    }
  }

  private remember(signature: string, now: number): void {
    this.lastSentAt.delete(signature);
    if (this.lastSentAt.size >= MAX_TRACKED_SIGNATURES) {
      const oldest = this.lastSentAt.keys().next();
      if (oldest.done !== true) this.lastSentAt.delete(oldest.value);
    }
    this.lastSentAt.set(signature, now);
  }
}

export const errorEmailThrottle = new ErrorEmailThrottle();

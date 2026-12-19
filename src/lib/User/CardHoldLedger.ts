export const CARD_HOLD_TTL_MS = 15 * 60 * 1000;

export interface CardHold {
  readonly owner: string;
  readonly cards: number;
  readonly expiresAt: number;
}

// Cards a free conversion in this process has passed the monthly check for but
// not yet counted. Nothing here is written anywhere, so a crash strands no
// allowance: the database only ever holds delivered cards.
export class CardHoldLedger {
  private readonly holds = new Set<CardHold>();
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly ttlMs = CARD_HOLD_TTL_MS,
    private readonly now: () => number = Date.now
  ) {}

  heldFor(owner: string | number, except: CardHold | null = null): number {
    const key = String(owner);
    const at = this.now();
    let total = 0;
    for (const hold of this.holds) {
      if (hold.expiresAt <= at) {
        this.holds.delete(hold);
      } else if (hold.owner === key && hold !== except) {
        total += hold.cards;
      }
    }
    return total;
  }

  hold(owner: string | number, cards: number): CardHold {
    const hold = {
      owner: String(owner),
      cards,
      expiresAt: this.now() + this.ttlMs,
    };
    this.holds.add(hold);
    return hold;
  }

  release(hold: CardHold | null): void {
    if (hold != null) {
      this.holds.delete(hold);
    }
  }

  async oneAtATime<T>(
    owner: string | number,
    task: () => Promise<T>
  ): Promise<T> {
    const key = String(owner);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const run = previous.then(task);
    const settled = run.then(
      () => undefined,
      () => undefined
    );
    this.queues.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.queues.get(key) === settled) {
        this.queues.delete(key);
      }
    }
  }
}

export const processCardHolds = new CardHoldLedger();

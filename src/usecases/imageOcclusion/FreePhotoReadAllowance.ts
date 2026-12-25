function monthKey(now: Date): string {
  return `${now.getFullYear()}-${now.getMonth()}`;
}

export interface PhotoReadReservation {
  release(): void;
}

export class FreePhotoReadAllowance {
  private readonly reservedThisMonth = new Map<string, number>();
  private readonly locks = new Map<string, Promise<void>>();
  private currentMonth: string;

  constructor(
    private readonly limit: number,
    private readonly now: () => Date = () => new Date()
  ) {
    this.currentMonth = monthKey(this.now());
  }

  async tryReserve(
    owner: string | number,
    countPersisted: () => Promise<number>
  ): Promise<PhotoReadReservation | null> {
    const subject = String(owner);
    return this.withSubjectLock(subject, async () => {
      const persisted = await countPersisted();
      this.rollMonth();
      const used = Math.max(
        persisted,
        this.reservedThisMonth.get(subject) ?? 0
      );
      if (used >= this.limit) {
        return null;
      }
      this.reservedThisMonth.set(subject, used + 1);
      return this.reservationFor(subject, this.currentMonth);
    });
  }

  private reservationFor(subject: string, month: string): PhotoReadReservation {
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.releaseIn(subject, month);
      },
    };
  }

  private releaseIn(subject: string, month: string): void {
    this.rollMonth();
    if (month !== this.currentMonth) return;
    const reserved = this.reservedThisMonth.get(subject) ?? 0;
    if (reserved <= 1) {
      this.reservedThisMonth.delete(subject);
    } else {
      this.reservedThisMonth.set(subject, reserved - 1);
    }
  }

  private rollMonth(): void {
    const month = monthKey(this.now());
    if (month !== this.currentMonth) {
      this.reservedThisMonth.clear();
      this.currentMonth = month;
    }
  }

  private async withSubjectLock<T>(
    subject: string,
    run: () => Promise<T>
  ): Promise<T> {
    const previous = this.locks.get(subject) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.locks.set(subject, tail);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (this.locks.get(subject) === tail) {
        this.locks.delete(subject);
      }
    }
  }
}

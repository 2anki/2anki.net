function monthKey(now: Date): string {
  return `${now.getFullYear()}-${now.getMonth()}`;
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
    subject: string,
    countPersisted: () => Promise<number>
  ): Promise<boolean> {
    return this.withSubjectLock(subject, async () => {
      const persisted = await countPersisted();
      this.rollMonth();
      const reserved = this.reservedThisMonth.get(subject) ?? 0;
      if (Math.max(persisted, reserved) >= this.limit) {
        return false;
      }
      this.reservedThisMonth.set(subject, reserved + 1);
      return true;
    });
  }

  release(subject: string): void {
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

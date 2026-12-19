export interface AnkifySyncClaim {
  owner: number;
  background: boolean;
}

export type AnkifySyncSlot =
  | { taken: true; release: () => void }
  | { taken: false; reason: 'owner_busy' | 'at_capacity' };

export class AnkifySyncSlots {
  private readonly busyOwners = new Set<number>();
  private held = 0;

  constructor(
    private readonly limit: number,
    private readonly reservedForBackground: number
  ) {}

  tryTake(claim: AnkifySyncClaim): AnkifySyncSlot {
    if (this.busyOwners.has(claim.owner)) {
      return { taken: false, reason: 'owner_busy' };
    }
    const ceiling = claim.background
      ? this.limit
      : this.limit - this.reservedForBackground;
    if (this.held >= ceiling) {
      return { taken: false, reason: 'at_capacity' };
    }
    this.busyOwners.add(claim.owner);
    this.held += 1;
    let released = false;
    return {
      taken: true,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.busyOwners.delete(claim.owner);
        this.held -= 1;
      },
    };
  }
}

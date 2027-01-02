export const ZIP_PHOTO_READS_PER_ZIP = 200;
export const ZIP_PHOTO_READS_PER_MONTH = 2000;
export const ZIP_IMAGE_QUIZ_SURFACE = 'zip_image_quiz';

export type ZipPhotoReadLimit = 'zip' | 'month' | 'unavailable';

export interface ZipPhotoReadOwner {
  userId: number | null;
  anonymousPassId: number | null;
  requestId?: string;
}

export interface ZipPhotoReadLimits {
  perZip: number;
  perMonth: number;
}

export interface ZipPhotoReadNotice {
  limit: ZipPhotoReadLimit;
  read: number;
  notRead: number;
  cap: number;
}

export interface ZipPhotoReadReservation {
  leftThisMonth: number;
  release(): Promise<void>;
}

export type ReserveZipPhotoRead = (
  perMonth: number
) => Promise<ZipPhotoReadReservation | null>;

export interface TakenZipPhotoRead {
  giveBack(): Promise<void>;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

export class ZipPhotoReadAllowance {
  private read = 0;
  private notRead = 0;
  private monthUsedUp = false;
  private countUnavailable = false;
  private limitReached?: ZipPhotoReadLimit;

  constructor(
    readonly owner: ZipPhotoReadOwner,
    private readonly reserve: ReserveZipPhotoRead,
    private readonly limits: ZipPhotoReadLimits = {
      perZip: ZIP_PHOTO_READS_PER_ZIP,
      perMonth: ZIP_PHOTO_READS_PER_MONTH,
    }
  ) {}

  async take(): Promise<TakenZipPhotoRead | null> {
    if (this.countUnavailable) {
      return this.refuse('unavailable');
    }
    if (this.monthUsedUp) {
      return this.refuse('month');
    }
    if (this.read >= this.limits.perZip) {
      return this.refuse('zip');
    }
    const reservation = await this.reserveOrUnavailable();
    if (reservation === 'unavailable') {
      this.countUnavailable = true;
      return this.refuse('unavailable');
    }
    if (reservation == null) {
      this.monthUsedUp = true;
      return this.refuse('month');
    }
    this.read += 1;
    this.monthUsedUp = reservation.leftThisMonth <= 0;
    return { giveBack: () => this.giveBack(reservation) };
  }

  notice(): ZipPhotoReadNotice | null {
    if (this.limitReached == null) {
      return null;
    }
    return {
      limit: this.limitReached,
      read: this.read,
      notRead: this.notRead,
      cap:
        this.limitReached === 'zip' ? this.limits.perZip : this.limits.perMonth,
    };
  }

  private async reserveOrUnavailable(): Promise<
    ZipPhotoReadReservation | null | 'unavailable'
  > {
    try {
      return await this.reserve(this.limits.perMonth);
    } catch (reserveError) {
      console.warn('[zip-image-quiz] monthly photo read count failed', {
        name: errorName(reserveError),
      });
      return 'unavailable';
    }
  }

  private async giveBack(reservation: ZipPhotoReadReservation): Promise<void> {
    this.read -= 1;
    this.monthUsedUp = false;
    try {
      await reservation.release();
    } catch (releaseError) {
      console.warn('[zip-image-quiz] photo read reservation release failed', {
        name: errorName(releaseError),
      });
    }
  }

  private refuse(limit: ZipPhotoReadLimit): null {
    this.notRead += 1;
    this.limitReached ??= limit;
    return null;
  }
}

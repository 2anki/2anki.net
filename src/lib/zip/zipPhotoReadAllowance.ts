export const ZIP_PHOTO_READS_PER_ZIP = 200;
export const ZIP_PHOTO_READS_PER_MONTH = 2000;
export const ZIP_IMAGE_QUIZ_SURFACE = 'zip_image_quiz';

export type ZipPhotoReadLimit = 'zip' | 'month';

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

export class ZipPhotoReadAllowance {
  private readsEarlierThisMonth?: Promise<number>;
  private read = 0;
  private notRead = 0;
  private limitReached?: ZipPhotoReadLimit;

  constructor(
    readonly owner: ZipPhotoReadOwner,
    private readonly countReadsEarlierThisMonth: () => Promise<number>,
    private readonly limits: ZipPhotoReadLimits = {
      perZip: ZIP_PHOTO_READS_PER_ZIP,
      perMonth: ZIP_PHOTO_READS_PER_MONTH,
    }
  ) {}

  async tryTake(): Promise<boolean> {
    this.readsEarlierThisMonth ??= this.countReadsEarlierThisMonth();
    const earlier = await this.readsEarlierThisMonth;
    if (earlier + this.read >= this.limits.perMonth) {
      return this.refuse('month');
    }
    if (this.read >= this.limits.perZip) {
      return this.refuse('zip');
    }
    this.read += 1;
    return true;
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
        this.limitReached === 'month'
          ? this.limits.perMonth
          : this.limits.perZip,
    };
  }

  private refuse(limit: ZipPhotoReadLimit): false {
    this.notRead += 1;
    this.limitReached ??= limit;
    return false;
  }
}

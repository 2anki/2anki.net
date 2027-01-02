import { describe, expect, it } from 'vitest';
import {
  parseZipPhotoReadsCappedWarning,
  zipPhotoReadsCappedWarning,
  zipPhotoReadsCappedWarningText,
} from './zipPhotoReadsCappedWarning';

describe('zip photo reads capped warning', () => {
  it('round-trips the notice through the warning code', () => {
    const notice = {
      limit: 'month' as const,
      read: 12,
      notRead: 3,
      cap: 2000,
    };
    const warning = zipPhotoReadsCappedWarning(notice);
    expect(warning).toBe('zip-photo-reads-capped:month:12:3:2000');
    expect(parseZipPhotoReadsCappedWarning(warning)).toEqual(notice);
  });

  it.each(['zip-partly-recovered', 'zip-photo-reads-capped:week:1:2:3'])(
    'does not read %s as a capped warning',
    (warning) => {
      expect(parseZipPhotoReadsCappedWarning(warning)).toBeNull();
    }
  );

  it('says how many images AI read and where the rest went for the per-zip cap', () => {
    expect(
      zipPhotoReadsCappedWarningText({
        limit: 'zip',
        read: 200,
        notRead: 5,
        cap: 200,
      })
    ).toBe(
      '5 images in this zip are in the deck as plain images, without AI. AI reads up to 200 images per zip and read 200 here. Look for cards with only an image on the front. Upload them in another zip to have AI read them.'
    );
  });

  it('names the monthly cap and when it comes back', () => {
    expect(
      zipPhotoReadsCappedWarningText({
        limit: 'month',
        read: 0,
        notRead: 1,
        cap: 2000,
      })
    ).toBe(
      "1 image in this zip is in the deck as a plain image, without AI. AI read 0 here, and this month's 2000 AI image reads are used up. They come back on the 1st of next month."
    );
  });

  it.each([
    [
      1,
      "1 image in this zip is in the deck as a plain image, without AI. AI image reads couldn't be checked, so AI left it unread. Upload the zip again in a few minutes to have AI read it.",
    ],
    [
      4,
      "4 images in this zip are in the deck as plain images, without AI. AI image reads couldn't be checked, so AI left them unread. Upload the zip again in a few minutes to have AI read them.",
    ],
  ])(
    'says AI left %i unread because the reads could not be checked, without saying the month is used up',
    (notRead, text) => {
      expect(
        zipPhotoReadsCappedWarningText({
          limit: 'unavailable',
          read: 0,
          notRead,
          cap: 2000,
        })
      ).toBe(text);
    }
  );

  it('round-trips a notice for reads that could not be checked', () => {
    const notice = {
      limit: 'unavailable' as const,
      read: 2,
      notRead: 3,
      cap: 2000,
    };
    expect(
      parseZipPhotoReadsCappedWarning(zipPhotoReadsCappedWarning(notice))
    ).toEqual(notice);
  });

  it('keeps the text to Latin-1 so it fits the X-Warning header', () => {
    const text = zipPhotoReadsCappedWarningText({
      limit: 'zip',
      read: 1,
      notRead: 1,
      cap: 1,
    });
    expect([...text].every((char) => char.charCodeAt(0) <= 0xff)).toBe(true);
  });
});

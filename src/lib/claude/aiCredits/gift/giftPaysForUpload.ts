import { creditMarkerHeld } from '../creditPaidUpload/creditConversionMarker';
import { uploadAiGiftMode, type UploadGiftModeDeps } from './uploadGiftMode';

export interface GiftPaysForUploadDeps {
  gift: () => UploadGiftModeDeps;
}

// Whether an account with no plan would convert this upload on the gift: an
// unexpired gift with credits and no other gift conversion running. The same
// two things that let a gift-only upload with Claude on reach Claude, so the
// default is never applied to an upload that would then be built without AI.
// The month's cards play no part: cards made with the credits are not counted.
export async function giftWouldPayForUpload(
  userId: number,
  deps: GiftPaysForUploadDeps
): Promise<boolean> {
  if (creditMarkerHeld(userId, deps.gift().now().getTime())) return false;
  return (await uploadAiGiftMode(userId, false, deps.gift)) === 'only';
}

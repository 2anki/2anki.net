// Runs the signed-in monthly limit as a 50/50 test for free accounts on the
// web (src/lib/upload/signedInWallArm.ts). On, half of them by account id get
// the limit wall when a deck would pass the monthly limit; the other half keep
// the cards that fit and the offer for the rest. Off, nobody is assigned an
// arm and everyone keeps the cards that fit.
export const SIGNED_IN_WALL_SPLIT_FLAG = 'signed_in_wall_split';

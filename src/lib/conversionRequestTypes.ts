import type { StructureRescueRule } from '../types/RescueCandidate';
import type { SignedInWallTestArm } from './upload/signedInWallArm';

export interface ConversionWorkerRequest {
  id: string;
  owner: string;
  isPaying: boolean;
  type?: string;
  title: string;
  jobDbId: string | number;
  frontField?: string;
  backField?: string;
  rescueRule?: StructureRescueRule;
  anonId?: string;
  signupOrigin?: string | null;
  requestId?: string;
  // Set by the request that queued the job while the signed-in wall split
  // runs (src/lib/upload/signedInWallArm.ts); absent outside the test.
  wallSplitArm?: SignedInWallTestArm;
  // Set when the native app queued the job. It takes the deck through the job
  // download, so no web deck_downloaded ever follows.
  client?: 'app';
}

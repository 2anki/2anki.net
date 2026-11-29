import type { StructureRescueRule } from '../types/RescueCandidate';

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
}

import type { WordLayoutChoice } from '../../lib/upload/wordLayoutChoice';
import type { KnownGuids } from '../../lib/anki/guidLedgerTypes';
import type { PythonCrashKind } from '../../lib/anki/buildPythonExitError';
import type { RescueCandidate } from '../../types/RescueCandidate';
import type { UploadIdentityContext } from '../../lib/parser/DeckParser';
import type Package from '../../lib/parser/Package';
import type CardOption from '../../lib/parser/Settings/CardOption';
import type Workspace from '../../lib/parser/WorkSpace';
import type { UploadedFile } from '../../lib/storage/types';
import type { EmptyDeckReason } from '../jobs/EmptyDeckError';
import type { AiGiftMode } from '../../lib/claude/aiCredits/gift/giftBalance';
import type { CancellableJobRow } from '../../data_layer/createJobCancelReader';

export interface UploadGenerationTask {
  paying: boolean;
  files: UploadedFile[];
  settings: CardOption;
  workspace: Workspace;
  enqueuedAt: number;
  userId: number | null;
  anonymousPassId?: number | null;
  aiGift?: AiGiftMode | null;
  boughtCredits?: boolean;
  knownGuids?: KnownGuids;
  uploadIdentity?: UploadIdentityContext;
  existingCardFingerprints?: string[];
  requestId?: string;
  cardLimit?: number;
  cancelWithJob?: CancellableJobRow;
}

export interface UploadGenerationFailure {
  message?: string;
  name?: string;
  stack?: string;
  systemError?: { code: string; errno: number };
  python?: { kind: PythonCrashKind; code: number | null; rawOutput: string };
  sourceFormat?: 'markdown';
  reason?: EmptyDeckReason;
  rescueCandidates?: RescueCandidate[];
  wordLayoutChoice?: WordLayoutChoice;
  claudeApiError?: boolean;
}

export type UploadGenerationResult =
  | {
      ok: true;
      packages: Package[];
      warnings: string[];
      cardFingerprints?: string[];
      cardsHeldBack?: number;
      emptyReason?: EmptyDeckReason;
      rescueCandidates?: RescueCandidate[];
    }
  | { ok: false; error: UploadGenerationFailure };

export const UPLOAD_GENERATION_TASK = 'uploadGeneration';

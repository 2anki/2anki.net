import type { AppliedWordLayout } from '../upload/wordLayoutChoice';
import type { IssuedCardGuid } from '../anki/guidLedgerTypes';
import type { UploadIdentityStats } from './DeckParser';
import type { ConversionEngine } from './conversionEngine';
import type { InducedRescue } from './induction/candidateRules';
import type { DeckScore } from './scoreCandidateDeck';

class Package {
  name: string;

  cardCount: number;

  mcqCount: number;

  mcqSkippedCount: number;

  droppedImageCount: number;

  emptyBackCount: number;

  parsePath?: string;

  overSplit = false;

  expiredNotionImageCount = 0;

  missingLocalImageCount = 0;

  plainTextFallbackImageCount = 0;

  cherrySkippedCount = 0;

  foldedToggleCount = 0;

  notionEmptyBackCount = 0;

  blankBackCount = 0;

  wordLayout?: AppliedWordLayout;

  cardsLeftOut = 0;

  apkgPath?: string;

  // Set by the worker from the conversion result so `conversion_succeeded` can
  // carry a bucketed page count — the denominator cards-per-page needs to tell a
  // short document's yield from a long one's. Undefined for non-PDF uploads.
  pdfPageCount?: number;

  // Set when a PDF with no usable text was turned into page-image cards, so
  // the response can say which kind the person got.
  pdfFallbackMode?: 'pairs' | 'single';

  coloredTextPageCount = 0;

  // Set by PrepareDeck, inside whichever branch produced the deck. The parent
  // process persists them — the worker pool has no database handle.
  engine?: ConversionEngine;

  score?: DeckScore;

  // Card GUIDs issued during this conversion that the user's ledger does not
  // hold yet. The parent process persists them — no database in the worker.
  guidEntries?: IssuedCardGuid[];

  // Shadow-read counts for the upload card-identity path. Summed across an
  // upload's packages and emitted as one `upload_identity_replayed` event.
  uploadIdentityStats?: UploadIdentityStats;

  // Set when the empty-deck structure rescue ran. Carries the winning (or
  // best-attempted) rule so the corpus records which structure rescued the
  // upload and whether it shipped or fell below the floor.
  inducedRule?: InducedRescue;

  constructor(
    name: string,
    cardCount: number = 0,
    mcqCount: number = 0,
    mcqSkippedCount: number = 0,
    droppedImageCount: number = 0,
    emptyBackCount: number = 0,
    parsePath?: string
  ) {
    this.name = name;
    this.cardCount = cardCount;
    this.mcqCount = mcqCount;
    this.mcqSkippedCount = mcqSkippedCount;
    this.droppedImageCount = droppedImageCount;
    this.emptyBackCount = emptyBackCount;
    this.parsePath = parsePath;
  }
}

export default Package;

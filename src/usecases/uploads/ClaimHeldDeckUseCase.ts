import type {
  HeldDeckSource,
  IHeldDeckRepository,
} from '../../data_layer/HeldDeckRepository';
import type HeldDecks from '../../data_layer/public/HeldDecks';
import type { UploadedFile } from '../../lib/storage/types';
import { EmptyDeckError } from '../jobs/EmptyDeckError';
import {
  ANONYMOUS_CARD_CAP,
  MonthlyLimitError,
} from '../users/CheckMonthlyCardLimitUseCase';
import {
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
} from '../../lib/parser/htmlTooLargeToParse';
import { isPreviewHoldKey } from '../../lib/upload/anonymousAiPreview';
import { SUBDECK_CARD_LIST_FILENAME } from '../../services/mcp/subdeckCardList';
import {
  isPassFirstTestArm,
  type PassFirstArm,
  type PassFirstTestArm,
} from '../../lib/upload/passFirstArm';

export class NoHeldDeckError extends Error {
  constructor() {
    super('No held deck for this visitor');
    this.name = 'NoHeldDeckError';
  }
}

export class HeldDeckExpiredError extends Error {
  constructor() {
    super('Held deck is no longer available');
    this.name = 'HeldDeckExpiredError';
  }
}

export interface HeldFileStore {
  getFileContents(key: string): Promise<{ Body: Buffer | undefined }>;
}

export interface HeldDeckConversion {
  downloadKey: string;
  cardCount: number;
  cardsHeldBack: number;
  // Lines with no answer the card limit cut along with the cards.
  cardsLeftOut?: number;
  deckName: string;
  heldForPlan?: boolean;
  deckCardCap?: number;
}

export interface HeldDeckConversionOptions {
  // Cut the deck to this many cards and save the source as a plan hold, so a
  // pass bought afterwards releases the rest without a re-upload.
  previewCap: number;
  // The held deck's full size, for the plan hold of an account with no free
  // cards left this month.
  heldCards: number;
}

export interface HeldDeckConverter {
  convertHeldFileForOwner(
    owner: string,
    file: UploadedFile,
    paying: boolean,
    source: null,
    requestId: string | undefined,
    cardOptions: unknown,
    options?: HeldDeckConversionOptions
  ): Promise<HeldDeckConversion>;
  convertHeldCardListForOwner(
    owner: string,
    file: UploadedFile,
    paying: boolean,
    requestId: string | undefined
  ): Promise<HeldDeckConversion>;
}

// Only a plan hold the connector saved can be a card list: the filename alone
// is never trusted, because a website hold keeps the name the visitor uploaded.
function isConnectorCardList(hold: HeldDecks, kind: HoldKind): boolean {
  return (
    kind === 'plan' &&
    hold.source === 'mcp' &&
    hold.filename === SUBDECK_CARD_LIST_FILENAME
  );
}

export type HoldKind = 'signup' | 'plan';

export interface ClaimResult {
  downloadKey: string;
  cardCount: number;
  deckName: string;
  kind: HoldKind;
  // Set when a free sign-up claim was cut, at the preview or at the cards
  // left this month, and had answered cards past the cut.
  cardsHeldBack?: number;
  cutAt?: 'preview' | 'month';
  deckCardCap?: number;
  // Set when the cut also left out lines with no answer.
  cardsLeftOut?: number;
  heldForPlan?: boolean;
  // Other plan holds the same claim built into My decks.
  alsoClaimed?: number;
  // Set when the claimed deck was saved by the connector.
  source?: HeldDeckSource;
  passFirstArm?: PassFirstTestArm;
}

export interface ClaimParams {
  anonId: string | null;
  owner: string;
  paying: boolean;
  requestId: string | undefined;
}

// A signed-in free user whose upload was cut at the monthly limit has the
// source file held under this key, so the full deck can be built once they
// pay. Only the owner reaches it: holdKeys derives it from the session, and
// isPlanHoldKey keeps a cookie forged in this shape out of the lookup.
const PLAN_HOLD_PREFIX = 'plan:';

// A claim builds the owner's plan holds one conversion after another inside
// the request, so it builds at most this many, newest first. Older ones stay
// claimable for the next claim until their TTL ends.
export const MAX_PLAN_HOLDS = 5;

export function planHoldKey(owner: string): string {
  return `${PLAN_HOLD_PREFIX}${owner}`;
}

// The anon_id cookie is client-controlled: a visitor who sets it to
// `plan:<someone>` must never reach another owner's plan hold.
export function isPlanHoldKey(anonId: string): boolean {
  return anonId.startsWith(PLAN_HOLD_PREFIX);
}

function holdKeys(
  anonId: string | null,
  owner: string | null,
  paying: boolean
) {
  const keys: { key: string; kind: HoldKind }[] = [];
  // A client-set anon_id cookie must never be treated as a sign-up hold key
  // when it carries a reserved namespace prefix: `plan:` is a signed-in plan
  // hold, and `preview:` is an anonymous AI-preview source. Either would let a
  // crafted cookie claim or peek a hold that belongs to another flow or user.
  if (anonId != null && !isPlanHoldKey(anonId) && !isPreviewHoldKey(anonId)) {
    keys.push({ key: anonId, kind: 'signup' });
  }
  if (paying && owner != null) {
    keys.push({ key: planHoldKey(owner), kind: 'plan' });
  }
  return keys;
}

function isMissingObjectError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name.includes('NoSuchKey');
}

export async function readHeldFile(
  store: HeldFileStore,
  storageKey: string,
  filename: string
): Promise<UploadedFile> {
  let body: Buffer | undefined;
  try {
    body = (await store.getFileContents(storageKey)).Body;
  } catch (error) {
    if (isMissingObjectError(error)) {
      throw new HeldDeckExpiredError();
    }
    throw error;
  }
  if (body == null) {
    throw new HeldDeckExpiredError();
  }
  return {
    fieldname: 'file',
    originalname: filename,
    encoding: '7bit',
    mimetype: 'application/octet-stream',
    size: body.byteLength,
    buffer: body,
    key: storageKey,
  } as unknown as UploadedFile;
}

export function isDeterministicRefusal(error: unknown): boolean {
  return (
    error instanceof MonthlyLimitError ||
    error instanceof HeldDeckExpiredError ||
    error instanceof EmptyDeckError ||
    isHtmlNestedTooDeeplyError(error) ||
    isHtmlTooLargeToParseError(error)
  );
}

export class ClaimHeldDeckUseCase {
  constructor(
    private readonly repository: IHeldDeckRepository,
    private readonly store: HeldFileStore,
    private readonly converter: HeldDeckConverter,
    private readonly passFirstTestLive: () => Promise<boolean> = async () =>
      false
  ) {}

  // A sign-up hold's arm is the one its gate showed, stored when the deck was
  // held, so a deck held before the test started keeps the sign-up-first
  // claim. A free sign-up in the pass-first arm releases the 21-card preview;
  // the full deck takes a plan claim. With the flag off or unreadable, every
  // stored arm gets the up-to-100-card claim.
  private async signupArm(
    kind: HoldKind,
    hold: HeldDecks
  ): Promise<PassFirstArm> {
    const storedArm = hold.pass_first_arm;
    if (kind !== 'signup' || !isPassFirstTestArm(storedArm)) {
      return 'off';
    }
    try {
      return (await this.passFirstTestLive()) ? storedArm : 'off';
    } catch (error) {
      console.error('[ClaimHeldDeck] pass-first flag read failed', error);
      return 'off';
    }
  }

  // A plan hold is only visible once the owner pays: before that there is
  // nothing to claim, and the full deck would be refused at the limit again.
  async peek(
    anonId: string | null,
    owner: string | null = null,
    paying = false
  ): Promise<{ cardCount: number; cardsHeldBack: number } | null> {
    const found = await this.findClaimable(holdKeys(anonId, owner, paying));
    if (found == null) {
      return null;
    }
    const { hold } = found;
    return { cardCount: hold.card_count, cardsHeldBack: hold.cards_held_back };
  }

  async execute(params: ClaimParams): Promise<ClaimResult> {
    const { anonId, owner, paying, requestId } = params;
    const keys = holdKeys(anonId, owner, paying);
    const found = await this.findClaimable(keys);
    if (found == null) {
      for (const { key } of keys) {
        if ((await this.repository.findNewestByAnonId(key)) != null) {
          throw new HeldDeckExpiredError();
        }
      }
      throw new NoHeldDeckError();
    }
    const { hold, kind } = found;
    const arm = await this.signupArm(kind, hold);
    const capToPreview = arm === 'pass_first' && !paying;
    const claimed = await this.repository.markClaimed(
      hold.id,
      Number(owner),
      new Date()
    );
    if (!claimed) {
      throw new HeldDeckExpiredError();
    }
    let result: ClaimResult;
    try {
      const file = await readHeldFile(
        this.store,
        hold.storage_key,
        hold.filename
      );
      const conversion = await this.convertHold(
        { hold, kind },
        file,
        { owner, paying, requestId },
        capToPreview
      );
      result = {
        downloadKey: conversion.downloadKey,
        cardCount: conversion.cardCount,
        deckName: conversion.deckName,
        kind,
        ...((conversion.cardsLeftOut ?? 0) > 0
          ? { cardsLeftOut: conversion.cardsLeftOut }
          : {}),
        ...(hold.source === 'mcp' ? { source: 'mcp' as const } : {}),
        ...(capToPreview || conversion.cardsHeldBack > 0
          ? {
              cardsHeldBack: conversion.cardsHeldBack,
              heldForPlan: conversion.heldForPlan === true,
              cutAt: capToPreview ? ('preview' as const) : ('month' as const),
            }
          : {}),
        ...(conversion.deckCardCap == null
          ? {}
          : { deckCardCap: conversion.deckCardCap }),
        ...(arm === 'off' ? {} : { passFirstArm: arm }),
      };
    } catch (error) {
      // Deterministic refusals consume the hold: a monthly-limit refusal, a
      // missing object, an empty deck and content nested too deeply or too
      // large to parse would repeat on every visit until the hold expires.
      // Anything else releases the claim so the next visit can try again.
      if (!isDeterministicRefusal(error)) {
        await this.repository.releaseClaim(hold.id, Number(owner));
      }
      throw error;
    }
    if (kind !== 'plan') {
      return result;
    }
    const alsoClaimed = await this.claimOtherPlanHolds(
      owner,
      paying,
      requestId,
      hold.id
    );
    return alsoClaimed > 0 ? { ...result, alsoClaimed } : result;
  }

  // The deck the visitor sees is already built and charged, so nothing here
  // may fail the claim: a transient error leaves that hold claimable for the
  // next visit, a deterministic refusal consumes it, and a database error
  // stops the extra builds with the decks made so far.
  private async claimOtherPlanHolds(
    owner: string,
    paying: boolean,
    requestId: string | undefined,
    claimedId: number
  ): Promise<number> {
    const progress: { released: number; holdId?: number } = { released: 0 };
    try {
      await this.buildOtherPlanHolds(
        owner,
        paying,
        requestId,
        claimedId,
        progress
      );
    } catch (error) {
      console.error('[ClaimHeldDeck] stopped building other plan holds', {
        requestId,
        holdId: progress.holdId,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
    return progress.released;
  }

  private async buildOtherPlanHolds(
    owner: string,
    paying: boolean,
    requestId: string | undefined,
    claimedId: number,
    progress: { released: number; holdId?: number }
  ): Promise<void> {
    const others = (
      await this.repository.findClaimable(
        planHoldKey(owner),
        new Date(),
        MAX_PLAN_HOLDS - 1
      )
    ).filter((hold) => hold.id !== claimedId);
    for (const hold of others) {
      progress.holdId = hold.id;
      if (
        !(await this.repository.markClaimed(hold.id, Number(owner), new Date()))
      ) {
        continue;
      }
      try {
        const file = await readHeldFile(
          this.store,
          hold.storage_key,
          hold.filename
        );
        await this.convertHold(
          { hold, kind: 'plan' },
          file,
          { owner, paying, requestId },
          false
        );
        progress.released += 1;
      } catch (error) {
        if (!isDeterministicRefusal(error)) {
          await this.repository.releaseClaim(hold.id, Number(owner));
        }
        console.error('[ClaimHeldDeck] could not build another plan hold', {
          requestId,
          holdId: hold.id,
          error: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
  }

  private convertHold(
    found: { hold: HeldDecks; kind: HoldKind },
    file: UploadedFile,
    claimant: { owner: string; paying: boolean; requestId: string | undefined },
    capToPreview: boolean
  ): Promise<HeldDeckConversion> {
    const { hold, kind } = found;
    const { owner, paying, requestId } = claimant;
    if (isConnectorCardList(hold, kind)) {
      return this.converter.convertHeldCardListForOwner(
        owner,
        file,
        paying,
        requestId
      );
    }
    if (capToPreview) {
      return this.converter.convertHeldFileForOwner(
        owner,
        file,
        paying,
        null,
        requestId,
        hold.card_options,
        {
          previewCap: ANONYMOUS_CARD_CAP,
          heldCards: hold.card_count + hold.cards_held_back,
        }
      );
    }
    return this.converter.convertHeldFileForOwner(
      owner,
      file,
      paying,
      null,
      requestId,
      hold.card_options
    );
  }

  private async findClaimable(keys: { key: string; kind: HoldKind }[]) {
    const now = new Date();
    for (const { key, kind } of keys) {
      const hold = await this.repository.findNewestClaimable(key, now);
      if (hold != null) {
        return { hold, kind };
      }
    }
    return null;
  }
}

export default ClaimHeldDeckUseCase;

import fs from 'node:fs';
import path from 'node:path';
import os, { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

import {
  extractJsonArray,
  getAnthropicClient,
  normalizeTag,
} from '../../lib/claude/ClaudeService';
import { PythonExitError } from '../../lib/anki/buildPythonExitError';
import { logToolDuration } from '../../lib/subprocess/logToolDuration';
import { ANKI_MATH_FRAGMENT } from '../../lib/claude/ankiMathFragment';
import {
  AiCreditsExhaustedError,
  withAiBudget,
} from '../../lib/claude/aiSpendGuard';
import { errorName } from '../../lib/log/errorName';
import {
  aiProviderSubjectOf,
  assertAiProviderChoiceBuilt,
  resolveCardModelProvider,
  type AiProviderSubject,
} from '../../lib/claude/providers/resolveCardModelProvider';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
import {
  AiProviderConsentRequiredError,
  assertAiProviderConsent,
} from '../../lib/claude/providers/AiProviderConsentRequiredError';
import type {
  CardModelProvider,
  CardModelProviderId,
} from '../../lib/claude/providers/CardModelProvider';
import {
  countVisionTokens,
  VISION_TOKEN_CEILING,
  VisionMediaType,
} from '../../lib/claude/countVisionTokens';
import {
  CREATE_DECK_DIR,
  CREATE_DECK_SCRIPT_PATH,
  TEMPLATE_DIR,
} from '../../lib/constants';
import { track } from '../../services/events/track';
import { recordClaudeUsage } from '../../lib/claude/recordClaudeUsage';
import { computeUsageCostUsd } from '../../lib/claude/pricing';
import type { IEventsRepository } from '../../data_layer/EventsRepository';
import { buildDeckStyle } from '../../lib/parser/buildDeckStyle';
import CardOption from '../../lib/parser/Settings/CardOption';
import {
  asValidMcq,
  classifyVerbatimShape,
  looksLikeMcqAttempt,
  type VerbatimCard,
} from '../../lib/vision/classifyVerbatimShape';
import {
  buildPhotoDirectionPrompt,
  buildPhotoReadPrompt,
  parsePhotoReadResponse,
  PHOTO_READ_MAX_TOKENS,
  type PhotoDirection,
  type PhotoNeedsChoice,
} from './photoOptions';
import {
  FreePhotoReadAllowance,
  type PhotoReadReservation,
} from './FreePhotoReadAllowance';

const MCQ_PROMPT_RULES = `- If the page shows a multiple-choice question with four options and a single correct answer, use: {"q":"question stem","options":["A","B","C","D"],"correct_index":0,"rationale":"why the correct option is right (optional)"}
- correct_index is the 0-based position of the right option; the options array must have exactly four entries
- If the source is not multiple choice, use the plain {"q":"...","a":"..."} shape instead`;

export const FREE_PHOTO_QUOTA_PER_MONTH = 5;
export const FREE_PHOTO_READS_PER_MONTH = FREE_PHOTO_QUOTA_PER_MONTH;
export const FREE_UNREAD_PHOTOS_PER_MONTH = 25;
export const PHOTO_ATTEMPTS_LIMITED_CODE = 'photo_attempts_limited';
const VISION_PHOTO_EVENT = 'vision_photo_converted';
const UNREAD_PHOTO_EVENT = 'vision_photo_unread';
export const THROWAWAY_EMAIL_PHOTO_CODE = 'disposable_email';

export interface PhotoTermsReader {
  isThrowawayAddress(userId: number): Promise<boolean>;
  boughtCreditsCover(userId: number, now: Date): Promise<boolean>;
}
const OPTIONS_OFFERED_EVENT = 'photo_options_offered';
const OPTIONS_READ_FAILED_EVENT = 'photo_options_read_failed';
const OPTION_CHOSEN_EVENT = 'photo_option_chosen';
const UNCAPPED_READ: PhotoReadReservation = { release: () => undefined };
const processFreePhotoReads = new FreePhotoReadAllowance(
  FREE_PHOTO_READS_PER_MONTH
);
const processFreeUnreadPhotos = new FreePhotoReadAllowance(
  FREE_UNREAD_PHOTOS_PER_MONTH
);
const DEFAULT_USAGE_SURFACE = 'photo_to_deck';

export type PhotoDensity = 'sparse' | 'balanced' | 'dense';
export type PhotoMode = 'generative' | 'verbatim';
export type PhotoCardStyle = 'generative' | 'heading-driven';

export const DEFAULT_PHOTO_DENSITY: PhotoDensity = 'balanced';
export const DEFAULT_PHOTO_MODE: PhotoMode = 'generative';
export const DEFAULT_PHOTO_CARD_STYLE: PhotoCardStyle = 'generative';

export interface PhotoToFlashcardsInput {
  imageBase64: string;
  mediaType: VisionMediaType;
  deckName: string;
  owner: string;
  aiProviderSubject?: AiProviderSubject;
  consentedProvider?: CardModelProviderId | null;
  isPaying: boolean;
  imageDimensions: { width: number; height: number };
  tokenCeilingOverride?: number;
  includeSourceImage?: boolean;
  density?: PhotoDensity;
  mode?: PhotoMode;
  cardStyle?: PhotoCardStyle;
  mcqEnabled?: boolean;
  usageSurface?: string;
  direction?: PhotoDirection;
  language?: string;
}

export type PhotoToFlashcardsOutcome =
  | { kind: 'deck'; result: PhotoToFlashcardsResult }
  | { kind: 'needs_choice'; choices: PhotoNeedsChoice };

export interface PhotoToFlashcardsResult {
  apkgPath: string;
  cardCount: number;
  estimatedCostUsd: number;
  tileCount: number;
  mcqCount: number;
  mcqSkippedCount: number;
}

export interface GeneratedFlashcard {
  front: string;
  back: string;
}

export interface PhotoVisionCards {
  decks: CompactDeck[];
  cards: GeneratedFlashcard[];
  cardCount: number;
  deckName: string;
  estimatedCostUsd: number;
  tileCount: number;
  inputTokens: number;
  outputTokens: number;
}

function ownerToUserId(owner: string): number | null {
  const n = Number(owner);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function resolveAgreedProvider(
  subject: AiProviderSubject,
  consentedProvider: CardModelProviderId | null | undefined
): Promise<CardModelProvider> {
  const provider = await resolveCardModelProvider(
    subject,
    getAnthropicClient()
  );
  assertAiProviderConsent(provider.id, consentedProvider);
  return provider;
}

function startOfMonth(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

const DENSITY_RULE: Record<PhotoDensity, string> = {
  sparse: 'Aim for 3 to 5 cards. Pick the highest-signal facts only.',
  balanced: 'Aim for 6 to 10 cards covering the main facts.',
  dense: 'Aim for 12 to 20 cards. Fan out every distinct fact on the image.',
};

export function buildVisionPrompt(
  density: PhotoDensity = DEFAULT_PHOTO_DENSITY,
  options: { mcqEnabled?: boolean } = {}
): string {
  const mcqLines = options.mcqEnabled ? `\n${MCQ_PROMPT_RULES}` : '';
  return `Extract atomic question-and-answer flashcard pairs from this image.

Output ONLY a compact JSON array. Format (nothing else — no markdown, no explanation):
[{"deck":"Deck Name","cards":[{"q":"front text","a":"back text","tags":["topic_tag"]}]}]

Rules:
- Each card tests one atomic fact
- Q is the question or term, A is the answer or definition
- Preserve important formatting but keep cards concise
- ${DENSITY_RULE[density]}
- Use the image content as the deck name if no other name is obvious
- Add 1–3 topic tags per card in the "tags" field: short, lowercase, snake_case, drawn from the actual content (e.g. "enzymes", "michaelis_menten") — not broad labels like "biology" or "chapter_4"${mcqLines}

${ANKI_MATH_FRAGMENT}`;
}

export function buildVerbatimPrompt(): string {
  return `Transcribe the questions and answers on this page exactly as written. Do not paraphrase. Do not invent questions. Do not add distractors. Do not expand abbreviations. If text is illegible, output the token [illegible] in place of that character or word. Preserve original ordering.

Output ONLY a compact JSON array. Format (nothing else — no markdown, no explanation):
[{"deck":"Deck Name","cards":[{"q":"question text","a":"answer text"}]}]

Rules:
- Copy each question and answer verbatim from the page — no rewording
- If the page shows MCQ options and a correct answer, use: {"q":"question text","options":["A","B","C","D"],"correct_index":0}
- If no correct answer is visible for an MCQ, omit "correct_index"
- If text is illegible, write [illegible] in its place
- Use the page title or subject as the deck name if visible; otherwise use "Verbatim deck"
- Do not add tags
- Preserve hierarchy: if the source has nested bullets, indented items, or nesting markers (→, >, -, •, *), emit the answer as nested HTML lists using <ul><li>…<ul><li>…</li></ul></li></ul>. Sibling items at the same level are separate <li> elements. Do not flatten a multi-level structure into a single line with > separators. If the source has no visible hierarchy (a single line or a flat list with no nesting), emit plain text — do not introduce spurious structure.

${ANKI_MATH_FRAGMENT}`;
}

export function buildHeadingDrivenVisionPrompt(): string {
  return `Extract flashcard pairs from this image, grouping by slide title or section heading.

Output ONLY a compact JSON array. Format (nothing else — no markdown, no explanation):
[{"deck":"Deck Name","cards":[{"q":"front text","a":"back text","tags":["topic_tag"]}]}]

Rules:
- Detect slide titles, section headings, or chapter titles visible on the image
- For each heading, produce 2–6 cards covering the key facts under that heading
- Each card tests one atomic fact
- Q is the question or term, A is the answer or definition
- Use the detected heading as a tag on each card so slides stay traceable (short, lowercase, snake_case)
- Add 1–3 content tags per card in addition to the heading tag
- Use the overall topic as the deck name
- If no distinct headings are visible, treat the full image as one section`;
}

function resolveBasePrompt(
  mode: PhotoMode,
  cardStyle: PhotoCardStyle,
  density: PhotoDensity,
  mcqEnabled: boolean
): string {
  if (mode === 'verbatim') return buildVerbatimPrompt();
  if (cardStyle === 'heading-driven') return buildHeadingDrivenVisionPrompt();
  return buildVisionPrompt(density, { mcqEnabled });
}

function resolvePrompt(
  input: PhotoToFlashcardsInput,
  mode: PhotoMode,
  mcqEnabled: boolean
): string {
  const base = resolveBasePrompt(
    mode,
    input.cardStyle ?? DEFAULT_PHOTO_CARD_STYLE,
    input.density ?? DEFAULT_PHOTO_DENSITY,
    mcqEnabled
  );
  if (input.direction == null) return base;
  return `${base}\n\n${buildPhotoDirectionPrompt(input.direction, input.language)}`;
}

const VISION_MAX_TOKENS = 8192;
const VISION_RETRY_MAX_TOKENS = 16384;

function findPython(): string {
  const envOverride = process.env.PYTHON ?? process.env.ANKI_PYTHON;
  if (envOverride) return envOverride;

  const venvPython = path.join(CREATE_DECK_DIR, 'venv', 'bin', 'python3');
  if (fs.existsSync(venvPython)) return venvPython;

  if (process.platform === 'win32') {
    const localPython = path.join(
      homedir(),
      'AppData',
      'Local',
      'Programs',
      'Python',
      'Python38',
      'python.exe'
    );
    if (fs.existsSync(localPython)) return localPython;
    for (const cmd of ['py', 'python', 'python3']) {
      try {
        execFileSync(cmd, ['--version'], { stdio: 'ignore' });
        return cmd;
      } catch {
        continue;
      }
    }
  }

  for (const p of [
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ]) {
    if (fs.existsSync(p)) return p;
  }

  return 'python3';
}

const DECK_BUILDER_FAILED_MESSAGE =
  'Something broke on our end building this deck. Try again. If it keeps failing, email support@2anki.net.';

// The builder's output carries the card text, so it rides on a
// PythonExitError: the response never carries it, and logs get only a
// redacted tail.
function deckBuilderError(
  code: number | null,
  rawOutput: string
): PythonExitError {
  return new PythonExitError(DECK_BUILDER_FAILED_MESSAGE, {
    kind: 'unknown',
    rawOutput,
    code,
  });
}

function runDeckBridge(workspaceDir: string): Promise<string> {
  const python = findPython();
  const deckInfoPath = path.join(workspaceDir, 'deck_info.json');
  return new Promise((resolve, reject) => {
    const proc = spawn(
      python,
      [CREATE_DECK_SCRIPT_PATH, deckInfoPath, TEMPLATE_DIR + path.sep],
      { cwd: workspaceDir }
    );
    logToolDuration(proc, 'python_photo');
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    proc.stdout.on('data', (chunk) => stdoutChunks.push(chunk.toString()));
    proc.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      const output = stdoutChunks.join('').trim();
      if (code !== 0) {
        return reject(
          deckBuilderError(code, stderrChunks.join('').trim() || output)
        );
      }
      const lastLine = output.split('\n').pop() ?? '';
      if (!lastLine.endsWith('.apkg')) {
        return reject(deckBuilderError(code, output));
      }
      resolve(lastLine);
    });
  });
}

function makeForbiddenError(): Error & { status: number } {
  const err = new Error('Ankify access required') as Error & { status: number };
  err.status = 403;
  return err;
}

function makePayloadTooLargeError(): Error & { status: number } {
  const err = new Error(
    'Photo is too large. Try a smaller or lower-resolution image.'
  ) as Error & { status: number };
  err.status = 413;
  return err;
}

function makeUnreadableVisionResponseError(): Error & {
  status: number;
  code: string;
} {
  const err = new Error(
    "Couldn't read the cards from this photo. Try a clearer or less dense image."
  ) as Error & { status: number; code: string };
  err.status = 422;
  err.code = 'unreadable';
  return err;
}

function makeNoReadyMadeQuestionsError(): Error & {
  status: number;
  code: string;
} {
  const err = new Error(
    'No ready-made questions found in this photo. Switch to Generate cards to make cards from this content.'
  ) as Error & { status: number; code: string };
  err.status = 422;
  err.code = 'no_ready_made_questions';
  return err;
}

class NoCardsFromPhotoError extends Error {
  readonly status = 422;
  readonly code = 'no_cards_generated';

  constructor() {
    super(
      'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.'
    );
  }
}

export function makeNoCardsGeneratedError(): Error & {
  status: number;
  code: string;
} {
  return new NoCardsFromPhotoError();
}

export function makeFreeQuotaReachedError(
  used: number,
  limit: number
): Error & {
  status: number;
  used: number;
  limit: number;
} {
  const err = new Error(
    `Free plan is ${limit} photos per month. You've used ${used}. Paid plans include AI credits for more.`
  ) as Error & { status: number; used: number; limit: number };
  err.status = 429;
  err.used = used;
  err.limit = limit;
  return err;
}

export function makePhotoAttemptsLimitedError(): Error & {
  status: number;
  code: string;
  used: number;
  limit: number;
} {
  const err = new Error(
    `Free plan allows ${FREE_UNREAD_PHOTOS_PER_MONTH} tries a month on photos we can't read, and they're used up. Paid plans include AI credits for more.`
  ) as Error & { status: number; code: string; used: number; limit: number };
  err.status = 429;
  err.code = PHOTO_ATTEMPTS_LIMITED_CODE;
  err.used = FREE_UNREAD_PHOTOS_PER_MONTH;
  err.limit = FREE_UNREAD_PHOTOS_PER_MONTH;
  return err;
}

// used and limit keep the shape of the monthly quota refusal, so a client
// that reads only those fields still shows a limit: this account's is zero.
export function makeThrowawayEmailPhotoError(): Error & {
  status: number;
  code: string;
  used: number;
  limit: number;
} {
  const err = new Error(
    "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans."
  ) as Error & { status: number; code: string; used: number; limit: number };
  err.status = 429;
  err.code = THROWAWAY_EMAIL_PHOTO_CODE;
  err.used = 0;
  err.limit = 0;
  return err;
}

type CompactCard = VerbatimCard;

interface CompactDeck {
  deck: string;
  cards: CompactCard[];
}

// VerbatimCard types q and a as strings, but the vision response is blind-cast
// from Claude's JSON and the verbatim MCQ shape carries neither an answer nor a
// rationale. Interpolating the missing field put the word "undefined" on the
// back of the card instead of leaving it empty.
function answerText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function cardBack(card: CompactCard): string {
  return answerText(card.a) || answerText(card.rationale);
}

function flattenDecksToCards(decks: CompactDeck[]): GeneratedFlashcard[] {
  return decks.flatMap((deck) =>
    deck.cards.map((card) => ({ front: card.q ?? '', back: cardBack(card) }))
  );
}

type VisionParseOutcome =
  | 'unparseable'
  | 'not_array'
  | 'empty'
  | 'no_usable_decks'
  | 'no_questions';

// Length and hash only: the reply can quote the photographed notes.
function logVisionParseOutcome(raw: string, reason: VisionParseOutcome): void {
  console.log(
    JSON.stringify({
      event: 'vision_parse_failed',
      reason,
      source: 'photo',
      response_length: raw.length,
      response_sha256_prefix: createHash('sha256')
        .update(raw)
        .digest('hex')
        .slice(0, 12),
    })
  );
}

function withStringTagsOnly(card: object): object {
  const { tags, ...rest } = card as { tags?: unknown };
  if (!Array.isArray(tags)) return rest;
  return {
    ...rest,
    tags: tags.filter((tag): tag is string => typeof tag === 'string'),
  };
}

// The model's own field set is wider than the shared parser's: an MCQ card
// carries options, correct_index, and rationale, which sanitizeCompactDecks
// drops. Cards keep their shape here; only entries that would crash the caller
// are removed — a deck with no cards array, a card with no usable front, or
// tags that are not an array of strings.
function sanitizeVisionDecks(parsed: unknown[]): CompactDeck[] {
  const decks: CompactDeck[] = [];
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) continue;
    const raw = entry as { deck?: unknown; cards?: unknown };
    if (!Array.isArray(raw.cards)) continue;
    const cards = raw.cards
      .filter((card): card is object => {
        if (typeof card !== 'object' || card === null) return false;
        const q = (card as { q?: unknown }).q;
        return typeof q === 'string' && q.trim().length > 0;
      })
      .map(withStringTagsOnly);
    decks.push({
      deck:
        typeof raw.deck === 'string' && raw.deck.trim().length > 0
          ? raw.deck
          : 'Photo deck',
      // The card shape is whatever the model emitted; buildDeckCards reads every
      // field defensively, which is why a cast is enough here.
      cards: cards as CompactCard[],
    });
  }
  return decks;
}

function parseClaudeVisionResponse(
  raw: string,
  mode: PhotoMode
): CompactDeck[] {
  const cleaned = raw.replace(/```json|```/g, '').trim();
  // Slicing from index 0 made a single sentence of preamble fatal on this path
  // while the shared parser shrugs it off. Prod carries vision_parse_failed on
  // complete responses for exactly that reason.
  const toParse = extractJsonArray(cleaned) ?? cleaned;

  let parsed: unknown;
  try {
    parsed = JSON.parse(toParse);
  } catch {
    logVisionParseOutcome(raw, 'unparseable');
    throw makeUnreadableVisionResponseError();
  }

  if (!Array.isArray(parsed)) {
    logVisionParseOutcome(raw, 'not_array');
    throw makeUnreadableVisionResponseError();
  }

  const decks = sanitizeVisionDecks(parsed);
  const totalCards = decks.reduce((sum, deck) => sum + deck.cards.length, 0);
  if (totalCards === 0) {
    // Verbatim forbids inventing questions, so a photo with no ready-made Q&A
    // parses cleanly to zero cards — a wrong-mode readable photo, not a misread.
    if (mode === 'verbatim') {
      logVisionParseOutcome(raw, 'no_questions');
      throw makeNoReadyMadeQuestionsError();
    }
    if (parsed.length > 0 && decks.length === 0) {
      logVisionParseOutcome(raw, 'no_usable_decks');
      throw makeUnreadableVisionResponseError();
    }
    logVisionParseOutcome(raw, 'empty');
    throw new NoCardsFromPhotoError();
  }
  return decks;
}

function mediaTypeToExt(mediaType: VisionMediaType): string {
  const extMap: Record<VisionMediaType, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
  };
  return extMap[mediaType];
}

interface BuildDeckInfoResult {
  deckInfo: Record<string, unknown>;
  mcqCount: number;
  mcqSkippedCount: number;
}

interface CardBaseFields {
  tags: string[];
  number: number;
  enableInput: boolean;
  answer: string;
  media: string[];
}

function buildBaseFields(
  card: CompactCard,
  index: number,
  sourceFilename: string | null
): CardBaseFields {
  return {
    tags: (card.tags ?? []).map(normalizeTag).filter((t) => t.length > 0),
    number: index,
    enableInput: false,
    answer: '',
    media: sourceFilename == null ? [] : [sourceFilename],
  };
}

function buildMcqCard(
  card: CompactCard,
  base: CardBaseFields,
  sourceImageTag: string
) {
  const validMcq = asValidMcq(card);
  if (validMcq == null) return null;
  const rationaleBack =
    validMcq.rationale.length > 0 ? validMcq.rationale : answerText(card.a);
  return {
    ...base,
    name: card.q,
    back: `${rationaleBack}${sourceImageTag}`,
    cloze: false,
    mcq: true,
    options: validMcq.options,
    correctIndices: [validMcq.correctIndex],
  };
}

function buildBasicCard(
  card: CompactCard,
  base: CardBaseFields,
  sourceImageTag: string,
  cloze: boolean
) {
  return {
    ...base,
    name: card.q,
    back: `${answerText(card.a)}${sourceImageTag}`,
    cloze,
  };
}

function sourceImageTagFor(sourceFilename: string | null): string {
  return sourceFilename == null
    ? ''
    : `<br><img src="${sourceFilename}" style="max-width:100%;height:auto;">`;
}

function buildDeckCards(
  decks: CompactDeck[],
  sourceFilename: string | null,
  mode: PhotoMode,
  mcqEnabled: boolean
): {
  cards: Record<string, unknown>[];
  mcqCount: number;
  mcqSkippedCount: number;
} {
  let mcqCount = 0;
  let mcqSkippedCount = 0;

  const cards = decks.flatMap((d) =>
    d.cards.map((c, i) => {
      const base = buildBaseFields(c, i, sourceFilename);
      const sourceImageTag = sourceImageTagFor(sourceFilename);

      if (mode === 'verbatim') {
        const shape = classifyVerbatimShape(c);
        const mcqCard =
          shape === 'mcq' ? buildMcqCard(c, base, sourceImageTag) : null;
        if (mcqCard != null) {
          mcqCount += 1;
          return mcqCard;
        }
        if (shape === 'basic' && looksLikeMcqAttempt(c)) mcqSkippedCount += 1;
        return buildBasicCard(c, base, sourceImageTag, shape === 'cloze');
      }

      if (mcqEnabled) {
        const mcqCard = buildMcqCard(c, base, sourceImageTag);
        if (mcqCard != null) {
          mcqCount += 1;
          return mcqCard;
        }
        if (looksLikeMcqAttempt(c)) mcqSkippedCount += 1;
      }

      return buildBasicCard(c, base, sourceImageTag, c.cloze ?? false);
    })
  );

  return { cards, mcqCount, mcqSkippedCount };
}

function buildDeckInfo(
  deckName: string,
  decks: CompactDeck[],
  sourceFilename: string | null,
  mode: PhotoMode,
  mcqEnabled: boolean
): BuildDeckInfoResult {
  const { cards, mcqCount, mcqSkippedCount } = buildDeckCards(
    decks,
    sourceFilename,
    mode,
    mcqEnabled
  );

  return {
    deckInfo: {
      name: deckName,
      id: Math.abs(
        Array.from(deckName).reduce(
          (h, ch) => Math.trunc(Math.imul(31, h) + (ch.codePointAt(0) ?? 0)),
          0
        )
      ),
      cards,
      style: buildDeckStyle(new CardOption({})),
      settings: {
        template: 'specialstyle',
        clozeModelName: 'n2a-cloze',
        basicModelName: 'n2a-basic',
        inputModelName: 'n2a-input',
        useNotionId: false,
      },
    },
    mcqCount,
    mcqSkippedCount,
  };
}

async function readFailingOpen(
  read: string,
  run: () => Promise<boolean>,
  onFailure: boolean
): Promise<boolean> {
  try {
    return await run();
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'photo_free_terms_read_failed',
        read,
        error: errorName(error),
      })
    );
    return onFailure;
  }
}

export class PhotoToFlashcardsUseCase {
  constructor(
    private readonly events?: IEventsRepository,
    private readonly accounts?: PhotoTermsReader,
    private readonly freeReads: FreePhotoReadAllowance = processFreePhotoReads,
    private readonly freeUnreadPhotos: FreePhotoReadAllowance = processFreeUnreadPhotos
  ) {}

  private async reserveFreeVisionCall(
    input: PhotoToFlashcardsInput
  ): Promise<PhotoReadReservation> {
    if (input.isPaying) return UNCAPPED_READ;
    const reservation = await this.freeUnreadPhotos.tryReserve(
      input.owner,
      () => this.countUnreadPhotos(input.owner)
    );
    if (reservation == null) {
      console.info(
        JSON.stringify({
          event: PHOTO_ATTEMPTS_LIMITED_CODE,
          surface: input.usageSurface ?? DEFAULT_USAGE_SURFACE,
        })
      );
      throw makePhotoAttemptsLimitedError();
    }
    return reservation;
  }

  private async countUnreadPhotos(owner: string): Promise<number> {
    if (this.events == null) return 0;
    const userId = ownerToUserId(owner);
    try {
      return await this.events.countByNameForUser(
        UNREAD_PHOTO_EVENT,
        startOfMonth(),
        userId,
        userId == null ? owner : null
      );
    } catch (countError) {
      console.warn('[photo] unread photo count failed', {
        name: countError instanceof Error ? countError.name : typeof countError,
      });
      return 0;
    }
  }

  private recordUnreadPhoto(
    input: PhotoToFlashcardsInput,
    readError: unknown
  ): void {
    if (input.isPaying) return;
    const userId = ownerToUserId(input.owner);
    const code = (readError as { code?: unknown } | null)?.code;
    track(UNREAD_PHOTO_EVENT, {
      userId,
      anonymousId: userId == null ? input.owner : null,
      props: {
        surface: input.usageSurface ?? DEFAULT_USAGE_SURFACE,
        reason: typeof code === 'string' ? code : 'unreadable',
      },
    });
  }

  // Both reads fail open: an outage on our side never refuses a photo that
  // main would have read, so a failed read leaves the ordinary free terms.
  private async losesFreePhotos(userId: number | null): Promise<boolean> {
    const accounts = this.accounts;
    if (accounts == null || userId == null) return false;
    const flagged = await readFailingOpen(
      'throwaway_address',
      () => accounts.isThrowawayAddress(userId),
      false
    );
    if (!flagged) return false;
    const covered = await readFailingOpen(
      'bought_credits',
      () => accounts.boughtCreditsCover(userId, new Date()),
      true
    );
    return !covered;
  }

  async generateCards(
    input: PhotoToFlashcardsInput
  ): Promise<PhotoVisionCards> {
    const userId = ownerToUserId(input.owner);
    const subject = input.aiProviderSubject ?? aiProviderSubjectOf(userId);
    await assertAiProviderChoiceBuilt(subject);

    if (!input.isPaying && (await this.losesFreePhotos(userId))) {
      console.info(
        JSON.stringify({
          event: 'photo_free_terms_refused',
          reason: THROWAWAY_EMAIL_PHOTO_CODE,
          surface: input.usageSurface ?? 'photo_to_deck',
        })
      );
      throw makeThrowawayEmailPhotoError();
    }

    if (!input.isPaying && this.events != null) {
      const used = await this.events.countByNameForUser(
        VISION_PHOTO_EVENT,
        startOfMonth(),
        userId,
        userId == null ? input.owner : null
      );
      if (used >= FREE_PHOTO_QUOTA_PER_MONTH) {
        throw makeFreeQuotaReachedError(used, FREE_PHOTO_QUOTA_PER_MONTH);
      }
    }

    const { tokens, tiles } = countVisionTokens({
      width: input.imageDimensions.width,
      height: input.imageDimensions.height,
      mediaType: input.mediaType,
    });

    const ceiling = input.tokenCeilingOverride ?? VISION_TOKEN_CEILING;

    if (tokens > ceiling) {
      throw makePayloadTooLargeError();
    }

    const provider = await resolveAgreedProvider(
      subject,
      input.consentedProvider
    );
    const mcqEnabled = (input.mcqEnabled ?? false) && input.isPaying;
    const mode = input.mode ?? DEFAULT_PHOTO_MODE;

    const createVisionMessage = (maxTokens: number) =>
      provider.readPhoto({
        image: { data: input.imageBase64, mediaType: input.mediaType },
        prompt: resolvePrompt(input, mode, mcqEnabled),
        maxTokens,
      });

    const visionCall = await this.reserveFreeVisionCall(input);
    const response = await withAiBudget(userId, async () => {
      let visionResponse = await createVisionMessage(VISION_MAX_TOKENS);
      recordClaudeUsage({
        surface: input.usageSurface ?? 'photo_to_deck',
        model: visionResponse.model,
        usage: visionResponse.usage,
        userId,
        provider: provider.id,
      });
      if (visionResponse.stop === 'max_tokens') {
        console.warn(
          '[Claude] Vision response truncated at max_tokens, retrying',
          {
            source: 'photo',
            maxTokens: VISION_MAX_TOKENS,
            retryMaxTokens: VISION_RETRY_MAX_TOKENS,
          }
        );
        visionResponse = await createVisionMessage(VISION_RETRY_MAX_TOKENS);
        recordClaudeUsage({
          surface: input.usageSurface ?? 'photo_to_deck',
          model: visionResponse.model,
          usage: visionResponse.usage,
          userId,
          provider: provider.id,
        });
      }
      return visionResponse;
    }).catch((callError: unknown) => {
      visionCall.release();
      throw callError;
    });

    const rawText = response.text;

    let decks: CompactDeck[];
    try {
      decks = parseClaudeVisionResponse(rawText, mode);
    } catch (readError) {
      this.recordUnreadPhoto(input, readError);
      throw readError;
    }
    visionCall.release();
    const cardCount = decks.reduce((sum, d) => sum + d.cards.length, 0);

    const inputTokens = response.usage?.input_tokens ?? tokens;
    const outputTokens = response.usage?.output_tokens ?? 0;
    const estimatedCostUsd = computeUsageCostUsd(response.model, {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
    });

    const deckName = input.deckName || (decks[0]?.deck ?? 'Photo deck');

    track(VISION_PHOTO_EVENT, {
      userId,
      anonymousId: userId == null ? input.owner : null,
      props: {
        // The spend ledger has carried this since the surface shipped, but the
        // usage event did not - so "how many people use photo to deck" could
        // only be answered by joining two event names, and nobody did.
        surface: input.usageSurface ?? 'photo_to_deck',
        card_count: cardCount,
        tile_count: tiles,
        source_mode: mode,
        card_style: input.cardStyle ?? DEFAULT_PHOTO_CARD_STYLE,
        density: input.density ?? DEFAULT_PHOTO_DENSITY,
      },
    });

    if (input.direction != null) {
      track(OPTION_CHOSEN_EVENT, {
        userId,
        anonymousId: userId == null ? input.owner : null,
        props: {
          surface: input.usageSurface ?? DEFAULT_USAGE_SURFACE,
          option_ids: input.direction.choices,
          has_instruction: input.direction.instruction != null,
          card_count: cardCount,
        },
      });
    }

    return {
      decks,
      cards: flattenDecksToCards(decks),
      cardCount,
      deckName,
      estimatedCostUsd,
      tileCount: tiles,
      inputTokens,
      outputTokens,
    };
  }

  async execute(
    input: PhotoToFlashcardsInput
  ): Promise<PhotoToFlashcardsResult> {
    const {
      decks,
      deckName,
      cardCount,
      estimatedCostUsd,
      tileCount,
      inputTokens,
      outputTokens,
    } = await this.generateCards(input);

    const mcqEnabled = (input.mcqEnabled ?? false) && input.isPaying;
    const mode = input.mode ?? DEFAULT_PHOTO_MODE;

    const embedSourceImage = input.includeSourceImage ?? true;
    const sourceFilename = embedSourceImage
      ? `source-${randomUUID()}.${mediaTypeToExt(input.mediaType)}`
      : null;

    const workspaceDir = path.join(os.tmpdir(), `vision-${randomUUID()}`);
    fs.mkdirSync(workspaceDir, { recursive: true });

    const { deckInfo, mcqCount, mcqSkippedCount } = buildDeckInfo(
      deckName,
      decks,
      sourceFilename,
      mode,
      mcqEnabled
    );

    let apkgPath: string;
    try {
      if (sourceFilename != null) {
        fs.writeFileSync(
          path.join(workspaceDir, sourceFilename),
          Buffer.from(input.imageBase64, 'base64')
        );
      }
      fs.writeFileSync(
        path.join(workspaceDir, 'deck_info.json'),
        JSON.stringify([{ ...deckInfo, freeExport: !input.isPaying }]),
        'utf-8'
      );
      apkgPath = await runDeckBridge(workspaceDir);
    } catch (err) {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
      throw err;
    }

    console.log(
      JSON.stringify({
        event: 'vision_call_success',
        estimated_cost_usd: estimatedCostUsd,
        tile_count: tileCount,
        media_type: input.mediaType,
        card_count: cardCount,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        mcq_count: mcqCount,
        mcq_skipped_count: mcqSkippedCount,
        source: 'photo',
      })
    );

    return {
      apkgPath,
      cardCount,
      estimatedCostUsd,
      tileCount,
      mcqCount,
      mcqSkippedCount,
    };
  }

  async executeOrOfferChoices(
    input: PhotoToFlashcardsInput
  ): Promise<PhotoToFlashcardsOutcome> {
    try {
      return { kind: 'deck', result: await this.execute(input) };
    } catch (err) {
      if (!(err instanceof NoCardsFromPhotoError) || input.direction != null) {
        throw err;
      }
      const reservation = await this.reserveRead(input);
      if (reservation == null) {
        logPhotoRead('free_reads_used');
        throw err;
      }
      const choices = await this.readPhotoOrReleaseSlot(input, reservation);
      if (choices == null) {
        throw err;
      }
      return { kind: 'needs_choice', choices };
    }
  }

  private async readPhotoOrReleaseSlot(
    input: PhotoToFlashcardsInput,
    reservation: PhotoReadReservation
  ): Promise<PhotoNeedsChoice | null> {
    try {
      return await this.readPhoto(input);
    } catch (readError) {
      if (
        readError instanceof AiCreditsExhaustedError ||
        readError instanceof AiProviderUnavailableError ||
        readError instanceof AiProviderConsentRequiredError
      ) {
        reservation.release();
      }
      throw readError;
    }
  }

  private async reserveRead(
    input: PhotoToFlashcardsInput
  ): Promise<PhotoReadReservation | null> {
    if (input.isPaying) return UNCAPPED_READ;
    try {
      return await this.freeReads.tryReserve(input.owner, () =>
        this.countPersistedReads(input.owner)
      );
    } catch (countError) {
      console.warn('[photo-options] read allowance check failed', {
        name: countError instanceof Error ? countError.name : typeof countError,
      });
      return null;
    }
  }

  private async countPersistedReads(owner: string): Promise<number> {
    if (this.events == null) return 0;
    const userId = ownerToUserId(owner);
    const anonymousId = userId == null ? owner : null;
    const since = startOfMonth();
    const [offered, failed] = await Promise.all([
      this.events.countByNameForUser(
        OPTIONS_OFFERED_EVENT,
        since,
        userId,
        anonymousId
      ),
      this.events.countByNameForUser(
        OPTIONS_READ_FAILED_EVENT,
        since,
        userId,
        anonymousId
      ),
    ]);
    return offered + failed;
  }

  private async readPhoto(
    input: PhotoToFlashcardsInput
  ): Promise<PhotoNeedsChoice | null> {
    const userId = ownerToUserId(input.owner);
    const anonymousId = userId == null ? input.owner : null;
    const surface = input.usageSurface ?? DEFAULT_USAGE_SURFACE;
    const trackFailure = (reason: string) => {
      logPhotoRead(reason);
      track(OPTIONS_READ_FAILED_EVENT, {
        userId,
        anonymousId,
        props: { surface, reason },
      });
    };

    const provider = await resolveAgreedProvider(
      aiProviderSubjectOf(userId),
      input.consentedProvider
    );
    let rawText: string;
    try {
      const response = await withAiBudget(userId, async () => {
        const readResponse = await provider.readPhoto({
          image: { data: input.imageBase64, mediaType: input.mediaType },
          prompt: buildPhotoReadPrompt(input.language),
          maxTokens: PHOTO_READ_MAX_TOKENS,
        });
        recordClaudeUsage({
          surface: `${surface}_read`,
          model: readResponse.model,
          usage: readResponse.usage,
          userId,
          provider: provider.id,
        });
        return readResponse;
      });
      rawText = response.text;
    } catch (readError) {
      if (readError instanceof AiCreditsExhaustedError) throw readError;
      console.warn('[photo-options] read call failed', {
        name: readError instanceof Error ? readError.name : typeof readError,
      });
      trackFailure('call_failed');
      return null;
    }

    const choices = parsePhotoReadResponse(rawText);
    if (choices == null) {
      trackFailure('unparseable');
      return null;
    }

    logPhotoRead(choices.nothingToStudy ? 'nothing_to_study' : 'options');
    track(OPTIONS_OFFERED_EVENT, {
      userId,
      anonymousId,
      props: {
        surface,
        option_ids: choices.options.map((option) => option.id),
        suggested_option_id: choices.suggestedOptionId,
        nothing_to_study: choices.nothingToStudy,
      },
    });
    return choices;
  }
}

function logPhotoRead(outcome: string): void {
  console.info(
    JSON.stringify({ event: 'photo_options_read', outcome, source: 'photo' })
  );
}

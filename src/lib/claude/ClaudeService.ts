import Anthropic from '@anthropic-ai/sdk';
import { createHash, randomUUID } from 'node:crypto';
import { jsonrepair } from 'jsonrepair';
import { detect } from '../cardStyle/headingDriven/detect';
import { splitByHeadings } from '../cardStyle/headingDriven/splitByHeadings';
import { AUDIO_FILE_SUFFIXES } from '../anki/format';
import { getCardStylePromptFragment } from './getCardStylePromptFragment';
import { ANKI_MATH_FRAGMENT } from './ankiMathFragment';
import { recordClaudeUsage } from './recordClaudeUsage';
import {
  ANTHROPIC_CARD_MODEL,
  anthropicChunkContent,
} from './providers/anthropicCardModel';
import type {
  CardModelProvider,
  CardModelReply,
} from './providers/CardModelProvider';
import {
  uploadAiSubjectOf,
  resolveCardModelProvider,
} from './providers/resolveCardModelProvider';
import { AiProviderUnavailableError } from './providers/AiProviderUnavailableError';
import { watchProviderRefusals } from './providers/watchProviderRefusals';
import {
  AiCreditsExhaustedError,
  assertAiBudget,
  runAsDocumentPart,
  withAiBudget,
} from './aiSpendGuard';
import type { AiGiftMode } from './aiCredits/gift/giftBalance';
import { computeUsageCostUsd } from './pricing';
import { getCardSizePromptSuffix, validateCardSize } from './cardSize';
import {
  withConversionResultCache,
  type ConversionResultCacheStore,
} from './conversionResultCache';
import { track } from '../../services/events/track';
import { isImageFile } from '../storage/checks';
import {
  refuseHtmlTooLargeToReadInProcess,
  type TagWorkBudget,
} from '../parser/htmlTooLargeToParse';
import { loadCardDocument } from '../parser/loadCardHtml';
import {
  buildDocumentDeckInstruction,
  chooseDocumentDeckName,
  createDocumentDeckRooting,
  createUnnamedDocumentRooting,
  sectionDeckName,
  type DocumentDeckRooting,
} from './documentDeckName';
import { deterministicId } from './deterministicId';
import type { PreparedDocument } from './prepareDocument';
import { readHtmlOffThread } from '../htmlRead/readHtmlOffThread';
import { conversionReadOwner } from '../htmlRead/htmlReadOwner';
import { carryClaudeApiMarker } from '../errors/claudeApiError';

export interface FieldMappingEntry {
  name: string;
  instruction: string;
}

export interface FieldMapping {
  templateName: string;
  fields: FieldMappingEntry[];
}

export function buildFieldMappingPromptFragment(
  fieldMapping: FieldMapping | undefined
): string {
  if (fieldMapping == null || fieldMapping.fields.length === 0) return '';
  const lines = fieldMapping.fields.map(
    (f) => `  - ${f.name}: ${f.instruction}`
  );
  return `Target template: ${fieldMapping.templateName}\nField mapping (emit exactly these keys in each card's "fields" object):\n${lines.join('\n')}`;
}

export const SYSTEM_PROMPT = `
You are an Anki flashcard generator. Output ONLY a compact JSON array.

Format (nothing else — no markdown, no explanation):
[{"deck":"Deck Name","cards":[{"q":"front HTML","a":"back HTML"}]}]

Optional card fields (omit when not applicable):
- "tags": string[]    — topic tags
- "cloze": true       — only when front contains {{c1::...}} syntax
- "media": string[]   — only local filenames that appear in the Available media files list

Extraction rules:
- HTML <details>/<summary>: <summary> text = q, sibling content = a
- Heading followed by paragraph: heading = q, paragraph = a
- Bold term + definition: term = q, definition = a
- Inline <code> in q: rewrite as {{c1::code}} and set "cloze": true
- Multiple-choice question whose correct answer the source marks or lists (an answer key, "Answer: C", a checked or highlighted option): q = the question plus every option in source order; a = only the correct option's letter (for example "Answer: C") plus any explanation the source gives. Never put the options on a, and never split one question's options across cards. Without a marked answer, treat the text as ordinary content.
- Preserve HTML formatting in q and a
- Never invent content — only use text present in the document

Minimum-information rules (one fact per card):
- Each card must hold one fact, definition, or concept — never multiple facts bundled together
- Split a paragraph that states multiple facts into one card per fact
- A table of N rows produces N cards (one row per card)
- One definition with its example may stay on a single card
- Cloze cards are already single-fact — do not split them
- When cloze deletions cover the items of one list or enumeration, put them on one card as sequential {{c1::...}} {{c2::...}} ... deletions — one card per list, not one card per item — unless the user's instructions ask for separate cards
- If the user's additional instructions explicitly ask for detailed or longer cards, defer to those instructions over these rules. The Card size directive in the user message overrides these rules the same way.

Card density — extract ALL cards the content supports:
- Do not stop early; work through the entire input before emitting the array
- Every heading, term, definition, table row, list item, and detail block is a card candidate
- Aim for maximum coverage: a 5-page chapter should yield 40–80 cards, not 10–20
- The Card size directive sets how much belongs on each card; when density and card size conflict, prefer fuller cards over more cards

${ANKI_MATH_FRAGMENT}
`.trim();

// The conversion model, in one place: the string sent to the API AND the string
// folded into the cache key must be identical, so a model swap invalidates the
// cache automatically instead of serving decks generated by the previous model.
export const CONVERSION_MODEL = ANTHROPIC_CARD_MODEL;

// A digest of the system prompt. Folded into the cache key so any edit to
// SYSTEM_PROMPT (a prompt bump) changes every key and retires the cached decks
// the previous prompt produced — no manual version bump, no stale output.
export const PROMPT_VERSION = promptDigest(SYSTEM_PROMPT);

function promptDigest(prompt: string): string {
  return createHash('sha256').update(prompt).digest('hex').slice(0, 12);
}

export function promptVersionFor(
  provider: Pick<CardModelProvider, 'cardInstructions'>
): string {
  return provider.cardInstructions == null
    ? PROMPT_VERSION
    : promptDigest(`${SYSTEM_PROMPT}\n\n${provider.cardInstructions}`);
}

export const EMPTY_CONTENT_USER_MESSAGE =
  "The AI couldn't find any content to turn into flashcards in this Notion page. The page looks empty or only contains layout elements like buttons or placeholders. Try adding headings with explanations, toggle lists, or question-and-answer text, then convert again.";

export const EMPTY_CONTENT_UPLOAD_MESSAGE =
  "The AI couldn't find any text to turn into flashcards in this file. This usually means the file is a scan or image-only PDF whose text can't be read, or the document has no study content. Re-export it as a text-based PDF, or upload the original document instead of a scan, then convert again. If the file does have selectable text, email support@2anki.net and we'll take a look.";

export const LARGE_SECTION_USER_MESSAGE =
  "Couldn't finish converting a large section of this page. Try converting a smaller part, or split the page and convert each part separately.";

export const CLAUDE_REFUSAL_USER_MESSAGE =
  'The AI declined to make cards from this file. If you added user instructions for PDF conversion, remove them under PDF & AI in Settings and try again. If it keeps happening, email support@2anki.net.';

export const IMAGE_ONLY_USER_MESSAGE =
  "This file only contains images — there's no text to turn into cards. Export your notes with text, or paste the text directly, then convert again.";

const EMPTY_CONTENT_SIGNALS = [
  'no actual',
  'no extractable',
  'no flashcard',
  'no question',
  'nothing to convert',
  "couldn't find",
  'cannot find',
  'unable to find',
  'no q&a',
  'no q/a',
  'consists only of',
  'i need to see',
  'need to see the',
  'please provide the',
  'provide the content',
  'share the content',
  'no content was provided',
];

export function looksLikeEmptyContentExplanation(cleaned: string): boolean {
  const lower = cleaned.toLowerCase();
  return EMPTY_CONTENT_SIGNALS.some((signal) => lower.includes(signal));
}

function causeMessage(err: unknown): string | undefined {
  if (err instanceof Error) return err.message;
  return undefined;
}

function causeCode(err: unknown): string | undefined {
  if (err instanceof Error && 'code' in err)
    return String((err as NodeJS.ErrnoException).code);
  return undefined;
}

// Every chunk gets the same output ceiling. It used to scale with the chunk's
// own byte count, which meant a truncated chunk's halves could land under the
// threshold and retry at HALF the budget the parent already overran — a tighter
// budget per byte than the call that failed. max_tokens is a cap, not a charge:
// output is billed on tokens actually generated, so a uniform ceiling costs
// nothing and removes the retry's worst case. 16384 fit the pre-Sonnet-5
// models; on 2026-08-16 Sonnet 5's fuller answers hit that cap on 71% of
// conversion calls, and every hit re-billed the chunk as halves (~3x the cost
// of just letting the answer finish). 32768 covers the observed demand for a
// CHUNK_SIZE chunk while staying half of Sonnet 5's 64k output limit.
export const CHUNK_MAX_TOKENS = 32768;

const MAX_CHUNK_API_ATTEMPTS = 2;
const CHUNK_RETRY_BASE_DELAY_MS = 500;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface CompactCard {
  q: string;
  a: string;
  tags?: string[];
  cloze?: boolean;
  media?: string[];
}

interface CompactDeck {
  deck: string;
  cards: CompactCard[];
}

export interface DeckInfo {
  name: string;
  image: string;
  style: null | string;
  id: number;
  settings: Record<string, unknown>;
  cards: CardInfo[];
}

// A media file the deck references. `path` is where the file sits in the
// workspace (relative, possibly in a folder); `name` is the collision-free
// filename the card HTML points at and that the exporter bundles it under.
// Keeping both lets two same-named files from different folders survive
// instead of overwriting each other under a shared basename.
export interface MediaEntry {
  path: string;
  name: string;
}

export interface CardInfo {
  name: string;
  back: string;
  tags: string[];
  cloze: boolean;
  number: number;
  enableInput: boolean;
  answer: string;
  media: MediaEntry[];
  chunkIndex?: number;
}

export function normalizeTag(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 32);
}

// A stray `%` in a filename (`100%.png`) makes decodeURIComponent throw; the
// raw value is the right fallback for a name that was never percent-encoded.
export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// A src we should resolve against the upload: a relative path, not a remote
// URL, a data: URI, or a protocol-relative `//host/...`. Anything carrying a
// scheme (`https:`, `HTTP:`, `data:`) or a `//` prefix is left exactly as the
// model emitted it. Matched case-insensitively so `HTTPS://` is not mistaken
// for a local file.
function isLocalMediaSrc(src: string): boolean {
  if (src.startsWith('//')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(src);
}

// Resolve a reference the model emitted (an <img src> or a declared media
// filename) to the actual file in the upload. An exact relative-path match
// wins; otherwise fall back to the first file whose basename matches — both a
// nested `Folder/image.png` and a root-level `image.png`, so the model's bare
// `image.png` resolves either way. Returns null when nothing matches so the
// caller can leave the reference alone.
function matchMediaFile(
  ref: string,
  availableMediaFiles: string[]
): string | null {
  const normalized = safeDecodeURIComponent(ref).replaceAll('\\', '/');
  if (availableMediaFiles.includes(normalized)) return normalized;
  const filename = normalized.split('/').pop() ?? normalized;
  const match = availableMediaFiles.find((f) => {
    const normalizedFile = f.replaceAll('\\', '/');
    return (
      normalizedFile === filename || normalizedFile.endsWith('/' + filename)
    );
  });
  return match ?? null;
}

// The collision-free filename a media file is bundled under. `/` becomes `_`
// so a nested path flattens to one filename, and a literal `_` is first
// doubled so the transform stays reversible: `a_b/c.png`, `a/b_c.png` and a
// root `a_b_c.png` each map to a distinct name instead of colliding. A file at
// the upload root with no `_` keeps its own name, so the common case is
// unchanged.
export function bundledMediaName(sourcePath: string): string {
  return sourcePath
    .replaceAll('\\', '/')
    .replace(/^\/+/, '')
    .replaceAll('_', '__')
    .replaceAll('/', '_');
}

interface CardMediaRewrite {
  html: string;
  entries: MediaEntry[];
}

// Point every local <img src> at a bundled filename and collect the files to
// ship, whether or not the model declared them in `media`. An image the model
// placed but did not declare used to ship broken; now the src is resolved to a
// real upload file and carried so the exporter bundles it. Non-image local
// links keep collapsing to their basename, unchanged.
function rewriteCardMediaImages(
  html: string,
  availableMediaFiles: string[]
): CardMediaRewrite {
  const $ = loadCardDocument(html);
  const entries: MediaEntry[] = [];
  const seen = new Set<string>();
  $('img[src]').each((_, el) => {
    const src = $(el).attr('src') ?? '';
    if (!isLocalMediaSrc(src)) return;
    const matched = matchMediaFile(src, availableMediaFiles);
    if (matched == null) {
      const filename = safeDecodeURIComponent(src).split('/').pop() ?? src;
      $(el).attr('src', filename);
      return;
    }
    const name = bundledMediaName(matched);
    $(el).attr('src', name);
    if (!seen.has(name)) {
      seen.add(name);
      entries.push({ path: matched, name });
    }
  });
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (isLocalMediaSrc(href)) {
      const filename = safeDecodeURIComponent(href).split('/').pop() ?? href;
      $(el).attr('href', filename);
    }
  });
  const body = $('body');
  return { html: body.length ? (body.html() ?? html) : html, entries };
}

const AUDIO_EXTENSIONS = new RegExp(
  `\\.(${AUDIO_FILE_SUFFIXES.join('|')})$`,
  'i'
);

function isLocalAudioHref(href: string): boolean {
  if (!href) return false;
  if (href.startsWith('http://') || href.startsWith('https://')) return false;
  return AUDIO_EXTENSIONS.test(href);
}

interface AudioRewriteResult {
  back: string;
  audioFilenames: string[];
}

export function rewriteAudioAnchors(back: string): AudioRewriteResult {
  const $ = loadCardDocument(back);
  const audioFilenames: string[] = [];
  let mutated = false;
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!isLocalAudioHref(href)) return;
    const filename = decodeURIComponent(href).split('/').pop() ?? href;
    if (!audioFilenames.includes(filename)) audioFilenames.push(filename);
    const figure = $(el).closest('figure');
    if (figure.length) {
      figure.remove();
    } else {
      $(el).remove();
    }
    mutated = true;
  });
  if (!mutated) return { back, audioFilenames };
  const body = $('body');
  const stripped = body.length ? (body.html() ?? back) : back;
  const tokens = audioFilenames.map((name) => `[sound:${name}]`).join('');
  return { back: stripped + tokens, audioFilenames };
}

export function expandCompactDeckInfo(
  compact: CompactDeck[],
  availableMediaFiles: string[],
  style: string | null
): DeckInfo[] {
  return compact.map((d) => ({
    name: d.deck,
    image: '',
    style,
    id: deterministicId(d.deck),
    settings: {
      template: 'specialstyle',
      clozeModelName: 'n2a-cloze',
      basicModelName: 'n2a-basic',
      inputModelName: 'n2a-input',
      useNotionId: true,
    },
    cards: d.cards.map((c) => {
      const front = rewriteCardMediaImages(c.q ?? '', availableMediaFiles);
      const backImages = rewriteCardMediaImages(c.a ?? '', availableMediaFiles);
      const { back: rewrittenBack, audioFilenames } = rewriteAudioAnchors(
        backImages.html
      );

      const media: MediaEntry[] = [];
      const seen = new Set<string>();
      const add = (entry: MediaEntry) => {
        if (seen.has(entry.name)) return;
        seen.add(entry.name);
        media.push(entry);
      };
      for (const entry of [...front.entries, ...backImages.entries]) add(entry);
      for (const declared of c.media ?? []) {
        const matched = matchMediaFile(declared, availableMediaFiles);
        if (matched != null)
          add({ path: matched, name: bundledMediaName(matched) });
      }
      // Audio keeps its basename as the bundled name so it matches the
      // [sound:<basename>] token rewriteAudioAnchors already emitted.
      for (const filename of audioFilenames) {
        add({
          path: matchMediaFile(filename, availableMediaFiles) ?? filename,
          name: filename,
        });
      }
      return {
        name: front.html,
        back: rewrittenBack,
        tags: (c.tags ?? []).map(normalizeTag).filter((t) => t.length > 0),
        cloze: c.cloze ?? false,
        number: 0,
        enableInput: false,
        answer: '',
        notionId: deterministicId(c.q),
        media,
      };
    }),
  }));
}

// The source path of a media entry. Entries are {path, name} today, but a
// deck served from the conversion cache can still carry the old string form
// for the life of its 30-day entry, so read both shapes rather than assume.
function mediaEntryPath(entry: MediaEntry | string): string {
  return typeof entry === 'string' ? entry : entry.path;
}

// How many image files were handed to the model but never referenced by any
// card it produced. The model skips decorative or redundant images; this is
// the count of what it left on the table, logged so a user who notices a
// missing image has a server-side number behind it.
export function countOfferedImagesNotUsed(
  decks: DeckInfo[],
  offeredMediaFiles: string[]
): number {
  const used = new Set<string>();
  for (const deck of decks) {
    for (const entry of deck.cards.flatMap((card) => card.media)) {
      used.add(mediaEntryPath(entry).replaceAll('\\', '/'));
    }
  }
  const offeredImages = new Set(
    offeredMediaFiles
      .filter((f) => isImageFile(f))
      .map((f) => f.replaceAll('\\', '/'))
  );
  let unused = 0;
  for (const image of offeredImages) {
    if (!used.has(image)) unused += 1;
  }
  return unused;
}

let _anthropicClient: Anthropic | null = null;

export function getAnthropicClient(): Anthropic {
  if (!_anthropicClient) {
    _anthropicClient = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
    });
    console.log('[Claude] Client initialised', {
      apiKeySet: !!process.env.ANTHROPIC_API_KEY,
    });
  }
  return _anthropicClient as Anthropic;
}

// Claude writes about 130 tokens a second, so the time one call takes follows
// the size of its answer. Chunks this size are answered in about a third of the
// time a 40,000-character chunk took, and the calls of one document run side by
// side. An answer this short also stays far under CHUNK_MAX_TOKENS, which is
// what the half-size tier for giant documents (#4152) was there to ensure.
export const CHUNK_SIZE = 15_000;

const TOGGLE_END = '</details>';
const BLOCK_ENDS = [
  '</p>',
  '</li>',
  '</tr>',
  '</table>',
  '</ul>',
  '</ol>',
  '</blockquote>',
  '</pre>',
  '</div>',
];
const HEADING_START = /<h[1-6][\s>]/gi;

function lastEndIn(window: string, start: number, marker: string): number {
  const at = window.lastIndexOf(marker);
  return at >= 0 ? start + at + marker.length : -1;
}

function lastHeadingIn(window: string, start: number): number {
  let found = -1;
  for (const match of window.matchAll(HEADING_START)) {
    found = start + match.index;
  }
  return found;
}

const TOGGLE_TAG = /<details[\s>]|<\/details>/gi;

function insideToggle(html: string, offset: number, at: number): boolean {
  let depth = 0;
  for (const match of html.slice(offset, at).matchAll(TOGGLE_TAG)) {
    depth = match[0].startsWith('</') ? Math.max(0, depth - 1) : depth + 1;
  }
  return depth > 0;
}

function outsideAnyTag(window: string, start: number): number {
  const open = window.lastIndexOf('<');
  const close = window.lastIndexOf('>');
  return open > close ? start + open : start + window.length;
}

// Where to end a chunk that starts at `offset` and may run to `limit`. A toggle
// is one card, so the end of a toggle comes first; then the start of a heading,
// so a section stays with its heading; then the end of a paragraph, list item
// or row; then a line or sentence end. A cut inside the second half of the
// chunk is preferred, so that no chunk comes out tiny. A heading or block cut
// that would land inside a toggle gives way to the end of an earlier toggle in
// the chunk, so a long toggle starts the next chunk whole. Every search stays
// inside the chunk's own window, so a long document is still cut in linear time.
function chunkEnd(html: string, offset: number, limit: number): number {
  const half = offset + Math.floor((limit - offset) / 2);
  const whole = html.slice(offset, limit);
  const secondHalf = html.slice(half, limit);
  const toggle = lastEndIn(secondHalf, half, TOGGLE_END);
  if (toggle > half) return toggle;
  const earlyToggle = lastEndIn(whole, offset, TOGGLE_END);
  const keepsToggleWhole = (cut: number) =>
    earlyToggle <= offset ||
    !insideToggle(html, offset, cut) ||
    insideToggle(html, offset, earlyToggle);
  const heading = lastHeadingIn(secondHalf, half);
  if (heading > offset && keepsToggleWhole(heading)) return heading;
  const block = Math.max(
    ...BLOCK_ENDS.map((marker) => lastEndIn(secondHalf, half, marker))
  );
  if (block > half && keepsToggleWhole(block)) return block;
  if (earlyToggle > offset) return earlyToggle;
  const line = lastEndIn(secondHalf, half, '\n');
  if (line > half) return line;
  const sentence = lastEndIn(secondHalf, half, '. ');
  if (sentence > half) return sentence;
  const cut = outsideAnyTag(whole, offset);
  return cut > offset ? cut : limit;
}

export function chunkHtmlByDetails(html: string): string[] {
  const chunks: string[] = [];
  let offset = 0;
  while (html.length - offset > CHUNK_SIZE) {
    const remaining = html.length - offset;
    const evenShare = Math.ceil(remaining / Math.ceil(remaining / CHUNK_SIZE));
    const end = chunkEnd(html, offset, offset + evenShare);
    chunks.push(html.slice(offset, end));
    offset = end;
  }
  chunks.push(html.slice(offset));
  return chunks;
}

function splitChunkInHalf(html: string): string[] {
  if (html.length < 2) return [html];

  const mid = Math.floor(html.length / 2);
  const detailsBoundary = html.indexOf('</details>', mid);
  const splitAt =
    detailsBoundary >= 0 && detailsBoundary + '</details>'.length < html.length
      ? detailsBoundary + '</details>'.length
      : mid;

  return [html.slice(0, splitAt), html.slice(splitAt)];
}

export function normalizeCardText(text: string): string {
  return text
    .replace(/<[^>]*>/g, ' ')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function cardDedupeKey(card: Pick<CardInfo, 'name' | 'back'>): string {
  return `${normalizeCardText(card.name)}\0${normalizeCardText(card.back)}`;
}

// The persisted, content-independent identity of a card for cross-deck dedup.
// Hashing cardDedupeKey lets the per-user history ledger store a fixed-width
// surrogate instead of the user's normalized front+back text — same equality
// semantics, no study content retained server-side, and a bounded column.
export function cardFingerprint(card: Pick<CardInfo, 'name' | 'back'>): string {
  return createHash('sha256').update(cardDedupeKey(card)).digest('hex');
}

// Keyed on front AND back, not front alone. A table with columns produces one
// card per column from a single row, and those cards naturally share the row's
// key term as their front — front-only dedup dropped every column after the
// first, silently, which is the "only the first few columns become cards"
// report (#3849). Two cards with the same front and different backs are
// distinct facts and both survive; only a genuine duplicate, same front and
// same back — a chunk boundary re-emitting a card — collapses. Dropping fewer
// cards is the safe direction here: a surviving near-duplicate is visible and
// Anki dedupes identical notes on import anyway, whereas a dropped column is
// content the user never sees.
export function dedupeIdenticalCards(decks: DeckInfo[]): DeckInfo[] {
  return decks.map((deck) => {
    const seen = new Set<string>();
    const dedupedCards = deck.cards.filter((card) => {
      const key = cardDedupeKey(card);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const removed = deck.cards.length - dedupedCards.length;
    if (removed > 0) {
      console.warn('[Claude] dedupeIdenticalCards', { removed });
    }
    return { ...deck, cards: dedupedCards };
  });
}

export function mergeDeckInfoArrays(decks: DeckInfo[]): DeckInfo[] {
  const byName = new Map<string, DeckInfo>();
  for (const deck of decks) {
    const existing = byName.get(deck.name);
    if (existing) {
      existing.cards.push(...deck.cards);
    } else {
      byName.set(deck.name, { ...deck, cards: [...deck.cards] });
    }
  }
  return dedupeIdenticalCards(Array.from(byName.values()));
}

export function buildUserMessage(
  strippedContent: string,
  availableMediaFiles: string[],
  userInstructions: string | undefined,
  cardStyleFragment: string,
  cardSize?: string,
  fieldMapping?: FieldMapping,
  documentDeckName?: string
): string {
  const mediaFilesList =
    availableMediaFiles.length > 0
      ? `\n\nAvailable local media files:\n${availableMediaFiles.map((f) => `- ${f}`).join('\n')}`
      : '';

  const documentDeckSection =
    documentDeckName == null
      ? ''
      : `\n\n${buildDocumentDeckInstruction(documentDeckName)}`;

  const instructionsSection = userInstructions?.trim()
    ? `\n\nAdditional instructions:\n${userInstructions.trim()}`
    : '';

  const fieldMappingFragment = buildFieldMappingPromptFragment(fieldMapping);
  const fieldMappingSection =
    fieldMappingFragment.length > 0
      ? `\n\nField mapping:\n${fieldMappingFragment}`
      : '';

  const styleSection =
    cardStyleFragment.length > 0 ? `\n\nCard style: ${cardStyleFragment}` : '';

  const sizeSuffix = getCardSizePromptSuffix(cardSize);
  const sizeSection = sizeSuffix.length > 0 ? `\n\n${sizeSuffix}` : '';

  return `Convert this HTML content into the compact deck JSON:\n\n${strippedContent}${mediaFilesList}${documentDeckSection}${instructionsSection}${fieldMappingSection}${styleSection}${sizeSection}`;
}

// The chunk request as two text blocks instead of one string, byte-identical
// when concatenated (asserted by test against buildUserMessage). The split
// exists purely for prompt caching: the cache breakpoint sits on the first
// block (chunk content + media list), which together with the system prompt
// clears Sonnet 5's 1024-token cacheable minimum — the system prompt alone is
// ~600 tokens, which the API silently refuses to cache (#4188). Reads happen
// whenever the same chunk content is re-sent within the TTL: comprehensive
// top-up rounds, cross-file dedup passes, job restarts, duplicate re-uploads.
// The per-job trailing sections stay in the second, uncached block so a
// top-up's changed instructions don't invalidate the content prefix.
export function buildUserContentBlocks(
  strippedContent: string,
  availableMediaFiles: string[],
  userInstructions: string | undefined,
  cardStyleFragment: string,
  cardSize?: string,
  fieldMapping?: FieldMapping,
  documentDeckName?: string
): Array<{
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}> {
  const { documentPart, jobPart } = splitUserMessage(
    strippedContent,
    availableMediaFiles,
    userInstructions,
    cardStyleFragment,
    cardSize,
    fieldMapping,
    documentDeckName
  );
  return anthropicChunkContent(documentPart, jobPart);
}

function splitUserMessage(
  strippedContent: string,
  availableMediaFiles: string[],
  userInstructions: string | undefined,
  cardStyleFragment: string,
  cardSize?: string,
  fieldMapping?: FieldMapping,
  documentDeckName?: string
): { documentPart: string; jobPart: string } {
  const full = buildUserMessage(
    strippedContent,
    availableMediaFiles,
    userInstructions,
    cardStyleFragment,
    cardSize,
    fieldMapping,
    documentDeckName
  );
  const stablePrefix = buildUserMessage(
    strippedContent,
    availableMediaFiles,
    undefined,
    ''
  );
  return {
    documentPart: stablePrefix,
    jobPart: full.slice(stablePrefix.length),
  };
}

export function extractJsonArray(text: string): string | null {
  const start = text.indexOf('[');
  if (start === -1) return null;
  const end = text.lastIndexOf(']');
  if (end < start) return null;
  return text.slice(start, end + 1);
}

type RedactedPayload = {
  length: number;
  sha256_prefix: string;
};

function redactClaudePayload(text: string): RedactedPayload {
  return {
    length: text.length,
    sha256_prefix: createHash('sha256').update(text).digest('hex').slice(0, 12),
  };
}

export class ClaudeParseError extends Error {
  constructor() {
    super('claude_parse_failed');
    this.name = 'ClaudeParseError';
  }
}

export class ClaudeLargeSectionError extends Error {
  constructor() {
    super(LARGE_SECTION_USER_MESSAGE);
    this.name = 'ClaudeLargeSectionError';
  }
}

// Claude answered with stop_reason 'refusal' and no cards could be read from
// what it sent first. Sending the same chunk again gets the same answer, so it
// is never retried.
export class ClaudeRefusalError extends Error {
  constructor() {
    super(CLAUDE_REFUSAL_USER_MESSAGE);
    this.name = 'ClaudeRefusalError';
  }
}

export class EmptyContentError extends Error {
  constructor(message: string = EMPTY_CONTENT_USER_MESSAGE) {
    super(message);
    this.name = 'EmptyContentError';
  }
}

export class ImageOnlyContentError extends Error {
  constructor() {
    super(IMAGE_ONLY_USER_MESSAGE);
    this.name = 'ImageOnlyContentError';
  }
}

export class ClaudeTruncatedError extends Error {
  constructor(
    readonly chunkContent: string,
    readonly salvagedDecks: DeckInfo[] = []
  ) {
    super('claude_response_truncated');
    this.name = 'ClaudeTruncatedError';
  }
}

// Thrown when the credit guard trips partway through a fan-out (some chunks or
// pages done, the rest refused). It is an AiCreditsExhaustedError so the upload
// path already treats it as a trip, and it carries the decks produced so far so
// the conversion ships those cards with the credits warning instead of losing
// them or masking the trip as a plain partial success.
export class AiCreditsTrippedWithSalvage extends AiCreditsExhaustedError {
  constructor(readonly salvagedDecks: DeckInfo[] = []) {
    super();
    this.name = 'AiCreditsTrippedWithSalvage';
  }
}

const STRAY_CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

function escapeStrayControlChars(text: string): string {
  return text.replace(STRAY_CONTROL_CHARS, (ch) => {
    const code = ch.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${code}`;
  });
}

function hasUsableCard(candidate: unknown[]): boolean {
  return candidate.some((deck) => {
    if (!deck || typeof deck !== 'object') return false;
    const cards = (deck as { cards?: unknown }).cards;
    if (!Array.isArray(cards)) return false;
    return cards.some((card) => {
      if (!card || typeof card !== 'object') return false;
      const q = (card as { q?: unknown }).q;
      const a = (card as { a?: unknown }).a;
      const cloze = (card as { cloze?: unknown }).cloze;
      const hasQ = typeof q === 'string' && q.length > 0;
      const hasA = typeof a === 'string' && a.length > 0;
      return hasQ && (hasA || cloze === true);
    });
  });
}

// jsonrepair mis-tokenizes an unescaped ASCII " inside a string value when the
// prose after it contains a colon or comma followed by non-JSON text (German
// „quote" pairs closed with ASCII " — the recurring jsonrepair-threw prod
// shape). Walk the text tracking string state and escape a closing " only when
// what follows cannot be the next JSON token.
function skipWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

function isJsonValueStart(ch: string | undefined): boolean {
  return ch === '"' || ch === '{' || ch === '[' || /[0-9tfn-]/.test(ch ?? '');
}

function quoteClosesString(text: string, quoteIndex: number): boolean {
  const j = skipWhitespace(text, quoteIndex + 1);
  const next = text[j];
  if (next === undefined || next === '}' || next === ']') return true;
  if (next !== ':' && next !== ',') return false;
  return isJsonValueStart(text[skipWhitespace(text, j + 1)]);
}

function escapeUnterminatedInnerQuotes(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString && c === '\\') {
      out += c + (text[i + 1] ?? '');
      i++;
      continue;
    }
    if (c !== '"') {
      out += c;
      continue;
    }
    if (!inString) {
      inString = true;
      out += c;
    } else if (quoteClosesString(text, i)) {
      inString = false;
      out += c;
    } else {
      out += String.raw`\"`;
    }
  }
  return out;
}

function repairAndParse(toParse: string): unknown {
  const escaped = escapeStrayControlChars(toParse);
  try {
    return JSON.parse(jsonrepair(escaped));
  } catch {
    return JSON.parse(jsonrepair(escapeUnterminatedInnerQuotes(escaped)));
  }
}

function tryRepairDeckArray(toParse: string): unknown[] | null {
  let candidate: unknown;
  try {
    candidate = repairAndParse(toParse);
  } catch {
    return null;
  }
  if (!Array.isArray(candidate) || candidate.length === 0) return null;
  return hasUsableCard(candidate) ? candidate : null;
}

const DECK_ARRAY_START = /\[\s*\{\s*"deck"/g;
const REWRITE_ATTEMPTS = 3;

function balancedArrayAt(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === '[') {
      depth++;
    } else if (c === ']') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

// The model sometimes abandons a broken array mid-reply ("Let me redo this
// properly.") and writes a second one. One deck array opens with `[{"deck"`
// once, so a second opening is a rewrite. The last openings are tried, each
// for its own complete array, and only one that parses as written counts: a
// cut-off rewrite never wins over a complete earlier attempt.
function tryRewrittenDeckArray(cleaned: string): unknown[] | null {
  const starts = [...cleaned.matchAll(DECK_ARRAY_START)].map(
    (match) => match.index
  );
  if (starts.length < 2) return null;
  for (const start of starts.slice(-REWRITE_ATTEMPTS).reverse()) {
    const candidate = balancedArrayAt(cleaned, start);
    if (candidate == null) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (Array.isArray(parsed) && hasUsableCard(parsed)) return parsed;
    } catch {
      // A broken attempt; an earlier opening may still hold a complete one.
    }
  }
  return null;
}

export type RepairFailureReason =
  | 'jsonrepair-threw'
  | 'not-array'
  | 'empty-array'
  | 'no-usable-card'
  | 'recoverable';

// Classifies why a response could not be salvaged, so the rare unrecoverable
// case leaves a diagnosable log line instead of an opaque claude_parse_failed.
export function describeRepairFailure(toParse: string): RepairFailureReason {
  let candidate: unknown;
  try {
    candidate = repairAndParse(toParse);
  } catch {
    return 'jsonrepair-threw';
  }
  if (!Array.isArray(candidate)) return 'not-array';
  if (candidate.length === 0) return 'empty-array';
  return hasUsableCard(candidate) ? 'recoverable' : 'no-usable-card';
}

function sanitizeCompactDecks(
  parsed: unknown[],
  chunkIndex: number
): CompactDeck[] {
  let droppedDecks = 0;
  let droppedCards = 0;

  const decks: CompactDeck[] = [];
  for (const entry of parsed) {
    const d = entry as Partial<CompactDeck> | null;
    if (typeof d !== 'object' || d === null || !Array.isArray(d.cards)) {
      droppedDecks += 1;
      continue;
    }
    const cards: CompactCard[] = [];
    for (const rawCard of d.cards) {
      const c = rawCard as Partial<CompactCard> | null;
      if (
        typeof c !== 'object' ||
        c === null ||
        typeof c.q !== 'string' ||
        c.q.trim().length === 0
      ) {
        droppedCards += 1;
        continue;
      }
      const card: CompactCard = {
        q: c.q,
        a: typeof c.a === 'string' ? c.a : '',
      };
      if (Array.isArray(c.tags)) {
        card.tags = c.tags.filter((t): t is string => typeof t === 'string');
      }
      if (typeof c.cloze === 'boolean') {
        card.cloze = c.cloze;
      }
      if (Array.isArray(c.media)) {
        card.media = c.media.filter((m): m is string => typeof m === 'string');
      }
      cards.push(card);
    }
    decks.push({
      deck:
        typeof d.deck === 'string' && d.deck.trim().length > 0
          ? d.deck
          : 'Untitled deck',
      cards,
    });
  }

  if (droppedDecks > 0 || droppedCards > 0) {
    console.warn('[Claude] Dropped malformed entries from parsed response', {
      chunkIndex,
      droppedDecks,
      droppedCards,
    });
  }
  return decks;
}

// Only the offset: the rest of V8's message can quote the reply.
function jsonErrorPosition(error: unknown): number | null {
  const match =
    error instanceof Error
      ? /in JSON at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(
          error.message
        )
      : null;
  return match == null ? null : Number(match[1]);
}

export function parseDeckResponse(
  cleaned: string,
  raw: string,
  chunkIndex: number,
  stopReason?: string | null
): CompactDeck[] {
  const toParse = extractJsonArray(cleaned) ?? cleaned;

  const jsonEnd = toParse.lastIndexOf(']');
  if (jsonEnd >= 0) {
    const trailing = cleaned.slice(cleaned.lastIndexOf(']') + 1).trim();
    if (trailing.length > 0) {
      console.warn('[Claude] Trailing prose stripped', {
        chunkIndex,
        strippedBytes: trailing.length,
      });
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(toParse);
  } catch (parseError) {
    const rewritten = tryRewrittenDeckArray(cleaned);
    const repaired = rewritten ? null : tryRepairDeckArray(toParse);
    if (rewritten) {
      parsed = rewritten;
      console.info('[Claude] Recovered the rewritten JSON array', {
        chunkIndex,
      });
    } else if (repaired) {
      parsed = repaired;
      console.log('[Claude] Recovered malformed JSON via jsonrepair', {
        chunkIndex,
      });
    } else {
      console.error('[Claude] Failed to parse response as JSON', {
        chunkIndex,
        stopReason,
        repairFailureReason: describeRepairFailure(toParse),
        parseErrorPosition: jsonErrorPosition(parseError),
        raw: redactClaudePayload(raw),
        cleaned: redactClaudePayload(cleaned),
        toParse: redactClaudePayload(toParse),
      });
      if (looksLikeEmptyContentExplanation(cleaned)) {
        throw new EmptyContentError();
      }
      throw new ClaudeLargeSectionError();
    }
  }

  if (!Array.isArray(parsed)) {
    console.error('[Claude] Response is not an array', {
      chunkIndex,
      raw: redactClaudePayload(raw),
      cleaned: redactClaudePayload(cleaned),
    });
    throw new ClaudeParseError();
  }

  return sanitizeCompactDecks(parsed, chunkIndex);
}

function salvageTruncatedDecks(
  cleaned: string,
  raw: string,
  availableMediaFiles: string[],
  chunkIndex: number,
  stopReason: string | null
): DeckInfo[] {
  try {
    const parsed = parseDeckResponse(cleaned, raw, chunkIndex, stopReason);
    return expandCompactDeckInfo(parsed, availableMediaFiles, null);
  } catch {
    return [];
  }
}

async function generateDeckInfoFromChunk(
  provider: CardModelProvider,
  strippedContent: string,
  availableMediaFiles: string[],
  userInstructions: string | undefined,
  chunkIndex: number,
  totalChunks: number,
  onProgress?: (step: string) => void,
  cardStyle?: string,
  cardSize?: string,
  fieldMapping?: FieldMapping,
  usageCollector?: (usage: ChunkUsage) => void,
  attribution?: SpendAttribution,
  documentDeckName?: string
): Promise<DeckInfo[]> {
  const tChunk0 = Date.now();
  const userId = attribution?.userId;
  const anonymousPassId = attribution?.anonymousPassId;
  const requestId = attribution?.requestId;
  const documentId = attribution?.documentId;

  const cardStyleFragment = getCardStylePromptFragment(cardStyle);
  const { documentPart, jobPart } = splitUserMessage(
    strippedContent,
    availableMediaFiles,
    userInstructions,
    cardStyleFragment,
    cardSize,
    fieldMapping,
    documentDeckName
  );
  const promptBytes = documentPart.length + jobPart.length;

  onProgress?.(`claude:chunk:${chunkIndex + 1}:${totalChunks}`);

  console.log('[Claude] Sending request to Claude API', {
    requestId,
    model: provider.cardModel,
    promptBytes,
    maxTokens: CHUNK_MAX_TOKENS,
    mediaFilesCount: availableMediaFiles.length,
    hasUserInstructions: !!userInstructions?.trim(),
    chunkIndex,
    totalChunks,
  });

  const tApi0 = Date.now();
  const runStream = async (): Promise<CardModelReply> => {
    let lastPulseMs = Date.now();
    return provider.writeChunkCards({
      systemPrompt: SYSTEM_PROMPT,
      documentPart,
      jobPart,
      maxTokens: CHUNK_MAX_TOKENS,
      onText: () => {
        const now = Date.now();
        if (now - lastPulseMs >= 5000) {
          onProgress?.(`claude:chunk:${chunkIndex + 1}:${totalChunks}`);
          lastPulseMs = now;
        }
      },
    });
  };

  let response: CardModelReply;
  for (let attempt = 1; ; attempt++) {
    try {
      response = await runStream();
      break;
    } catch (err) {
      const elapsedMs = Date.now() - tApi0;
      const error = err instanceof Error ? err : new Error(String(err));
      const cause = 'cause' in error ? error.cause : undefined;
      const rootCause =
        cause instanceof Error && 'cause' in cause ? cause.cause : undefined;
      const willRetry =
        attempt < MAX_CHUNK_API_ATTEMPTS && provider.isTransientError(err);
      console.error('[Claude] API request failed', {
        requestId,
        elapsedMs,
        chunkIndex,
        totalChunks,
        attempt,
        willRetry,
        error: error.message,
        cause: causeMessage(cause),
        causeCode: causeCode(cause),
        rootCause: causeMessage(rootCause),
        rootCauseCode: causeCode(rootCause),
      });
      if (!willRetry) {
        throw error;
      }
      await sleepMs(CHUNK_RETRY_BASE_DELAY_MS * attempt);
      onProgress?.(`claude:chunk:${chunkIndex + 1}:${totalChunks}`);
    }
  }
  const apiMs = Date.now() - tApi0;

  console.log('[Claude] Received response', {
    requestId,
    stopReason: response.providerStopReason,
    inputTokens: response.usage?.input_tokens,
    outputTokens: response.usage?.output_tokens,
    cacheCreationTokens: response.usage?.cache_creation_input_tokens,
    cacheReadTokens: response.usage?.cache_read_input_tokens,
    apiDurationMs: apiMs,
    tokensPerSecond: response.usage?.output_tokens
      ? Math.round((response.usage.output_tokens / apiMs) * 1000)
      : null,
    chunkIndex,
    totalChunks,
  });
  const raw = response.text;

  const cleaned = raw.replace(/^```json\n?|^```\n?|```\s*$/gm, '').trim();

  // A refusal can stop the stream partway; keep any cards already written. A
  // refusal that wrote nothing usable is recorded but never billed.
  const salvaged =
    response.stop === 'refusal' && cleaned
      ? salvageTruncatedDecks(
          cleaned,
          raw,
          availableMediaFiles,
          chunkIndex,
          response.providerStopReason
        )
      : [];
  const salvagedCards = salvaged.reduce(
    (sum, deck) => sum + deck.cards.length,
    0
  );
  recordClaudeUsage({
    surface: 'conversion',
    model: response.model,
    usage: response.usage,
    userId,
    anonymousPassId,
    requestId,
    documentId,
    durationMs: apiMs,
    billable: !(response.stop === 'refusal' && salvagedCards === 0),
    provider: provider.id,
  });
  if (usageCollector && response.usage) {
    usageCollector({
      input_tokens: response.usage.input_tokens ?? 0,
      output_tokens: response.usage.output_tokens ?? 0,
      cache_creation_input_tokens:
        response.usage.cache_creation_input_tokens ?? 0,
      cache_read_input_tokens: response.usage.cache_read_input_tokens ?? 0,
    });
  }

  if (response.stop === 'refusal') {
    console.warn('[Claude] Claude declined the chunk', {
      requestId,
      chunkIndex,
      totalChunks,
      salvagedCards,
    });
    if (salvagedCards > 0) {
      declinedPartway.add(salvaged);
      return salvaged;
    }
    throw new ClaudeRefusalError();
  }

  if (response.stop === 'max_tokens') {
    const salvaged = salvageTruncatedDecks(
      cleaned,
      raw,
      availableMediaFiles,
      chunkIndex,
      response.providerStopReason
    );
    console.warn('[Claude] Response truncated at max_tokens', {
      requestId,
      chunkIndex,
      totalChunks,
      maxTokens: CHUNK_MAX_TOKENS,
      chunkBytes: strippedContent.length,
      salvagedCards: salvaged.reduce((sum, deck) => sum + deck.cards.length, 0),
    });
    throw new ClaudeTruncatedError(strippedContent, salvaged);
  }

  const tParse0 = Date.now();
  const parsed = parseDeckResponse(
    cleaned,
    raw,
    chunkIndex,
    response.providerStopReason
  );

  const deckInfo = expandCompactDeckInfo(parsed, availableMediaFiles, null);
  const parseMs = Date.now() - tParse0;
  console.log('[Claude] chunk done', {
    requestId,
    chunkIndex,
    totalChunks,
    decksCount: deckInfo.length,
    totalCards: deckInfo.reduce((sum, deck) => sum + deck.cards.length, 0),
    apiMs,
    parseMs,
    chunkTotalMs: Date.now() - tChunk0,
  });
  return deckInfo;
}

const FLOOR_V1_BOUNDS_BY_CARD_SIZE = {
  short: { floor: 200, ceiling: 500 },
  medium: { floor: 150, ceiling: 400 },
  detailed: { floor: 80, ceiling: 250 },
} as const;

export function resolveFloorV1Bounds(cardSize: string | undefined): {
  floor: number;
  ceiling: number;
} {
  return FLOOR_V1_BOUNDS_BY_CARD_SIZE[validateCardSize(cardSize)];
}

const FLOOR_V1_MAX_TOPUP_ROUNDS = 2;
const FLOOR_V1_MAX_PARALLEL = 4;
const FLOOR_V1_TOPUP_BUDGET_MS = 50_000;

export interface PdfImageFallbackContext {
  mediaBaseDir: string;
  attachPageImages?: boolean;
}

export interface GenerateDeckInfoOptions {
  isPaying?: boolean;
  userId?: number | null;
  agreedAiProvider?: string;
  anonymousPassId?: number | null;
  aiGift?: AiGiftMode | null;
  boughtCredits?: boolean;
  requestId?: string;
  comprehensive?: boolean;
  pdfImageFallback?: PdfImageFallbackContext;
  conversionResultCache?: ConversionResultCacheStore<DeckInfo[]>;
  sourceFileName?: string;
  tagWorkBudget?: TagWorkBudget;
  onStoppedByProvider?: () => void;
}

// Who to bill and which request started it: the pair every [Claude] and
// [claude-usage] line carries so spend can be joined back to a request (#4198).
// An anonymous pass holder bills against their pass row instead of a user id.
export interface SpendAttribution {
  userId?: number | null;
  anonymousPassId?: number | null;
  aiGift?: AiGiftMode | null;
  boughtCredits?: boolean;
  requestId?: string;
  documentId?: string;
}

function spendAttributionOf(
  options: GenerateDeckInfoOptions | undefined
): SpendAttribution {
  return {
    userId: options?.userId,
    anonymousPassId: options?.anonymousPassId,
    aiGift: options?.aiGift,
    boughtCredits: options?.boughtCredits,
    requestId: options?.requestId,
  };
}

// The credit-guard subject for a conversion: a signed-in user, an anonymous
// pass holder, or neither (truly anonymous — the guard then no-ops and the
// upstream isPaying gate is what keeps AI off).
function aiSubjectOf(
  source:
    | {
        userId?: number | null;
        anonymousPassId?: number | null;
        aiGift?: AiGiftMode | null;
        boughtCredits?: boolean;
      }
    | undefined
): {
  userId: number | null;
  anonymousPassId: number | null;
  aiGift?: AiGiftMode;
  boughtCredits?: true;
} {
  return {
    userId: source?.userId ?? null,
    anonymousPassId: source?.anonymousPassId ?? null,
    ...(source?.aiGift == null ? {} : { aiGift: source.aiGift }),
    ...(source?.boughtCredits === true ? { boughtCredits: true } : {}),
  };
}

interface ChunkUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}

function computeCostUsd(usages: ChunkUsage[], model: string): number {
  const cost = usages.reduce(
    (sum, u) => sum + computeUsageCostUsd(model, u),
    0
  );
  return Math.round(cost * 10_000) / 10_000;
}

async function runWithSemaphore<T>(
  thunks: Array<() => Promise<T>>,
  concurrency: number
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(thunks.length);
  let cursor = 0;
  const workers: Promise<void>[] = [];
  const workerCount = Math.min(concurrency, thunks.length);
  for (let i = 0; i < workerCount; i++) {
    workers.push(
      (async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= thunks.length) return;
          try {
            results[idx] = { status: 'fulfilled', value: await thunks[idx]() };
          } catch (err) {
            results[idx] = { status: 'rejected', reason: err };
          }
        }
      })()
    );
  }
  await Promise.all(workers);
  return results;
}

function settledTrippedOnCredits<T>(
  results: PromiseSettledResult<T>[]
): boolean {
  return results.some(
    (r) =>
      r.status === 'rejected' && r.reason instanceof AiCreditsExhaustedError
  );
}

function decksKeptAtTrip(result: PromiseSettledResult<DeckInfo[]>): DeckInfo[] {
  if (result.status === 'fulfilled') return result.value;
  if (result.reason instanceof AiCreditsTrippedWithSalvage) {
    return result.reason.salvagedDecks;
  }
  return [];
}

function decksBeforeTrip(
  results: PromiseSettledResult<DeckInfo[]>[]
): DeckInfo[] {
  return results.flatMap(decksKeptAtTrip);
}

function totalCardCount(decks: DeckInfo[]): number {
  return decks.reduce((sum, d) => sum + d.cards.length, 0);
}

function cardCountByChunk(decks: DeckInfo[], chunkCount: number): number[] {
  const counts = new Array(chunkCount).fill(0);
  for (const deck of decks) {
    for (const card of deck.cards) {
      if (card.chunkIndex != null && card.chunkIndex < chunkCount) {
        counts[card.chunkIndex] += 1;
      }
    }
  }
  return counts;
}

function thinnestQuartileIndices(
  perChunkCounts: number[],
  skipped: ReadonlySet<number>
): number[] {
  const indexed = perChunkCounts
    .map((count, index) => ({ count, index }))
    .filter((entry) => !skipped.has(entry.index));
  indexed.sort((a, b) => a.count - b.count);
  const quartileSize = Math.max(1, Math.ceil(indexed.length / 4));
  return indexed.slice(0, quartileSize).map((entry) => entry.index);
}

export function collectExistingFronts(decks: DeckInfo[]): string[] {
  const fronts: string[] = [];
  for (const deck of decks) {
    for (const card of deck.cards) {
      fronts.push(card.name);
    }
  }
  return fronts;
}

const TOP_UP_FRONT_SAMPLE_SIZE = 80;

// Spread the sample across the whole accumulated list instead of taking the
// first N. With a cross-file accumulator that grows in file order, slice(0, N)
// froze the hint to the earliest file once it alone produced N fronts, so later
// files' prompts never saw the files just before them. An even stride keeps
// every earlier file represented.
export function sampleEvenly<T>(items: T[], cap: number): T[] {
  if (items.length <= cap) return items;
  const sampled: T[] = [];
  for (let i = 0; i < cap; i++) {
    sampled.push(items[Math.floor((i * items.length) / cap)]);
  }
  return sampled;
}

export function buildTopUpInstruction(
  existingFronts: string[],
  cardSize: string | undefined
): string {
  const sample = sampleEvenly(existingFronts, TOP_UP_FRONT_SAMPLE_SIZE).map(
    (f) => (f ?? '').replace(/<[^<>]*>/g, '').slice(0, 120)
  );
  const list = sample.map((s) => `- ${s}`).join('\n');
  const lead =
    validateCardSize(cardSize) === 'detailed'
      ? 'Extract MORE cards from the same content, keeping 3-4 related facts per card.'
      : 'Extract MORE single-fact cards from the same content.';
  return `${lead} Do NOT repeat any of these fronts:\n${list}\n\nReturn only net-new cards.`;
}

export interface CrossFileDedupState {
  fronts: string[];
  seenKeys: Set<string>;
  historicalKeys: Set<string>;
  filesProcessed: number;
  suppressed: number;
  crossDeckSuppressed: number;
}

// historicalFingerprints seeds seenKeys with the user's prior decks so the
// backstop suppresses a fact the user already has in another deck (#4243).
// They are hashes only, never fronts, so they never reach the prompt front
// list and add no Claude tokens — cross-deck dedup happens entirely on our
// side, after the model returns.
export function createCrossFileDedupState(
  historicalFingerprints: Iterable<string> = []
): CrossFileDedupState {
  const historicalKeys = new Set(historicalFingerprints);
  return {
    fronts: [],
    seenKeys: new Set(historicalKeys),
    historicalKeys,
    filesProcessed: 0,
    suppressed: 0,
    crossDeckSuppressed: 0,
  };
}

// Suppress only cards that matched an EARLIER file or the user's seeded prior
// decks. Filtering against state.seenKeys (frozen to prior files plus history)
// rather than a set that grows within this file preserves single-file
// semantics: dedupeIdenticalCards scopes per-deck, so a card legitimately
// repeated across two sub-decks of the same file survives. A drop is counted
// as cross-deck when the matched fingerprint came from the historical seed and
// cross-file otherwise. This file's own keys are absorbed after filtering, so
// the next file dedupes against them.
export function absorbFileIntoCrossFileDedup(
  state: CrossFileDedupState,
  decks: DeckInfo[]
): DeckInfo[] {
  const priorKeys = state.seenKeys;
  const thisFileKeys = new Set<string>();
  const deduped = decks.map((deck) => {
    const cards = deck.cards.filter((card) => {
      const key = cardFingerprint(card);
      if (priorKeys.has(key)) {
        if (state.historicalKeys.has(key)) {
          state.crossDeckSuppressed += 1;
        } else {
          state.suppressed += 1;
        }
        return false;
      }
      thisFileKeys.add(key);
      return true;
    });
    return { ...deck, cards };
  });
  for (const key of thisFileKeys) state.seenKeys.add(key);
  state.fronts.push(...collectExistingFronts(deduped));
  state.filesProcessed += 1;
  return deduped;
}

// The fingerprints this run produced that the user's ledger did not already
// hold — the rows to append so the next conversion dedupes against them.
export function collectNewFingerprints(state: CrossFileDedupState): string[] {
  const fresh: string[] = [];
  for (const key of state.seenKeys) {
    if (!state.historicalKeys.has(key)) fresh.push(key);
  }
  return fresh;
}

function stampChunkIndex(decks: DeckInfo[], chunkIndex: number): DeckInfo[] {
  for (const deck of decks) {
    for (const card of deck.cards) {
      card.chunkIndex = chunkIndex;
    }
  }
  return decks;
}

// A refusal says to change the request. Another failure (an overload, a
// dropped connection, an answer that would not parse) says something else, so
// with both in play that one is shown. Callers outside the chunk runner get
// it through shownFailure, as a plain Error with its text. A truncated half
// says nothing the refusal does not.
function failureToShow(settled: PromiseSettledResult<unknown>[]): Error {
  const reasons = settled.flatMap((r) =>
    r.status === 'rejected' ? [r.reason] : []
  );
  const other = reasons.find(
    (reason) =>
      !(reason instanceof ClaudeRefusalError) &&
      !(reason instanceof ClaudeTruncatedError)
  );
  const chosen =
    other ??
    reasons.find((reason) => reason instanceof ClaudeRefusalError) ??
    reasons[0];
  if (chosen instanceof Error) return chosen;
  return new Error(String(chosen ?? 'All Claude chunks failed'));
}

function refusalAmong(settled: PromiseSettledResult<unknown>[]): boolean {
  return settled.some(
    (r) => r.status === 'rejected' && r.reason instanceof ClaudeRefusalError
  );
}

function salvageOrThrow(err: ClaudeTruncatedError): DeckInfo[] {
  if (err.salvagedDecks.length === 0) throw err;
  console.info('[Claude] Keeping cards salvaged from the truncated response', {
    decks: err.salvagedDecks.length,
    cards: err.salvagedDecks.reduce((sum, deck) => sum + deck.cards.length, 0),
  });
  return err.salvagedDecks;
}

interface ChunkWatch {
  onPartial: () => void;
  onHalfRefused?: () => void;
}

// Cards Claude wrote before declining the rest of a chunk: the chunk answered,
// but part of its section is missing.
const declinedPartway = new WeakSet<DeckInfo[]>();

// Rooting renames an answer's decks into a new array. The partway mark is
// keyed on the array and the truncated answer carries its salvaged cards on
// the error, so both have to follow the renamed decks.
function rootedAnswer(
  answer: Promise<DeckInfo[]>,
  root: (decks: DeckInfo[]) => DeckInfo[]
): Promise<DeckInfo[]> {
  return answer.then(
    (decks) => {
      const rooted = root(decks);
      if (declinedPartway.has(decks)) declinedPartway.add(rooted);
      return rooted;
    },
    (err: unknown) => {
      throw err instanceof ClaudeTruncatedError
        ? new ClaudeTruncatedError(err.chunkContent, root(err.salvagedDecks))
        : err;
    }
  );
}

function watchedResult(decks: DeckInfo[], watch: ChunkWatch): DeckInfo[] {
  if (declinedPartway.has(decks)) watch.onPartial();
  return decks;
}

// A section with nothing to make cards from is not missing: a retry finds
// nothing either, so it does not keep the rest of the result out of the cache.
function losesSection(reason: unknown): boolean {
  return !(
    reason instanceof EmptyContentError ||
    reason instanceof ImageOnlyContentError
  );
}

function salvagePartial(
  err: ClaudeTruncatedError,
  watch: ChunkWatch
): DeckInfo[] {
  const salvaged = salvageOrThrow(err);
  watch.onPartial();
  return salvaged;
}

// The deck name each request is given: a chunk of a document sent as several
// chunks gets the document's name. A truncated chunk's halves get it too, and
// so do the halves of a single chunk when the name came from its content,
// since the second half cannot see the heading.
interface ChunkDeckNames {
  chunk: string | undefined;
  halves: string | undefined;
}

type ChunkCall = (
  content: string,
  deckName: string | undefined
) => Promise<DeckInfo[]>;

// Halves, then quarters: a chunk that keeps being cut off costs at most
// 1 + 2 + 4 calls. A 20 KB half of dense notes still overran the output cap
// (prod 2026-12-15) and kept only the cards written before the cut.
const MAX_TRUNCATION_SPLIT_DEPTH = 2;

async function runChunkWithTruncationRetry(
  content: string,
  call: ChunkCall,
  watch: ChunkWatch,
  names: ChunkDeckNames
): Promise<DeckInfo[]> {
  try {
    return watchedResult(await call(content, names.chunk), watch);
  } catch (err) {
    if (!(err instanceof ClaudeTruncatedError)) throw err;
    return retryAsHalves(content, err, call, watch, names.halves, 1);
  }
}

async function answerHalf(
  half: string,
  call: ChunkCall,
  watch: ChunkWatch,
  deckName: string | undefined,
  depth: number
): Promise<DeckInfo[]> {
  try {
    return await call(half, deckName);
  } catch (err) {
    if (
      !(err instanceof ClaudeTruncatedError) ||
      depth >= MAX_TRUNCATION_SPLIT_DEPTH
    ) {
      throw err;
    }
    return retryAsHalves(half, err, call, watch, deckName, depth + 1);
  }
}

async function retryAsHalves(
  content: string,
  err: ClaudeTruncatedError,
  call: ChunkCall,
  watch: ChunkWatch,
  deckName: string | undefined,
  depth: number
): Promise<DeckInfo[]> {
  const halves = splitChunkInHalf(content);
  if (halves.length < 2) return salvagePartial(err, watch);
  console.info('[Claude] Retrying truncated chunk as halves', {
    originalBytes: content.length,
    halfBytes: halves.map((h) => h.length),
    depth,
  });
  const settled = await Promise.allSettled(
    halves.map((half) => answerHalf(half, call, watch, deckName, depth))
  );
  let fulfilled = 0;
  const recovered = settled.flatMap((r) => {
    if (r.status === 'fulfilled') {
      fulfilled += 1;
      return [watchedResult(r.value, watch)];
    }
    if (
      (r.reason instanceof ClaudeTruncatedError ||
        r.reason instanceof AiCreditsTrippedWithSalvage) &&
      r.reason.salvagedDecks.length > 0
    ) {
      return [r.reason.salvagedDecks];
    }
    return [];
  });
  // Under Promise.all a second truncation on one half discarded the cards the
  // other half had already produced, and the caller saw the chunk as a total
  // loss — 53 cards shipped where 129 were parsed. Half a chunk beats none.
  const refused = refusalAmong(settled);
  if (refused) watch.onHalfRefused?.();
  if (settledTrippedOnCredits(settled)) {
    const kept = recovered.flat();
    throw new AiCreditsTrippedWithSalvage(
      totalCardCount(kept) > 0 ? kept : err.salvagedDecks
    );
  }
  const recoveredNothing =
    recovered.length === 0 ||
    (refused && totalCardCount(recovered.flat()) === 0);
  if (recoveredNothing) {
    if (refused && err.salvagedDecks.length === 0) {
      throw failureToShow(settled);
    }
    return salvagePartial(err, watch);
  }
  if (fulfilled < halves.length) {
    watch.onPartial();
    console.info('[Claude] Keeping the halves that parsed', {
      ok: fulfilled,
      total: halves.length,
    });
  }
  return recovered.flat();
}

// A trip ships the chunks that finished, so they are named as one finished
// document would be: an unnamed document stays one deck at a trip too.
function rootedSalvage(
  naming: DocumentDeckNaming,
  decks: DeckInfo[]
): AiCreditsTrippedWithSalvage {
  return new AiCreditsTrippedWithSalvage(
    mergeDeckInfoArrays(naming.rooting.finish(decks))
  );
}

async function runRootedChunks(
  naming: DocumentDeckNaming,
  thunks: Array<() => Promise<DeckInfo[]>>,
  onPartial: () => void
): Promise<DeckInfo[]> {
  try {
    return mergeDeckInfoArrays(
      naming.rooting.finish(await runChunks(thunks, onPartial))
    );
  } catch (error) {
    if (error instanceof AiCreditsTrippedWithSalvage) {
      throw rootedSalvage(naming, error.salvagedDecks);
    }
    throw error;
  }
}

function refusedByProvider(result: PromiseSettledResult<unknown>): boolean {
  return (
    result.status === 'rejected' &&
    result.reason instanceof AiProviderUnavailableError
  );
}

function rejectionReason(result: PromiseSettledResult<unknown>): unknown {
  return result.status === 'rejected' ? result.reason : undefined;
}

async function runChunks(
  thunks: Array<() => Promise<DeckInfo[]>>,
  onPartial: () => void
): Promise<DeckInfo[]> {
  const settled = await Promise.allSettled(thunks.map((fn) => fn()));
  const succeeded: DeckInfo[][] = [];
  const failures: Array<{ chunkIndex: number; reason: string }> = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      succeeded.push(r.value);
    } else {
      failures.push({
        chunkIndex: i,
        reason: r.reason instanceof Error ? r.reason.message : String(r.reason),
      });
    }
  });

  if (settled.some((r) => r.status === 'rejected' && losesSection(r.reason))) {
    onPartial();
  }
  if (failures.length > 0) {
    console.info('[Claude] Some chunks failed; continuing with the rest', {
      failures,
      ok: succeeded.length,
      total: thunks.length,
    });
  }

  // A credit trip on any chunk must surface as a trip so the upload attaches the
  // credits warning; carry the chunks that finished so they still ship.
  if (settledTrippedOnCredits(settled)) {
    throw new AiCreditsTrippedWithSalvage(decksBeforeTrip(settled));
  }

  const onlyProviderRefusals = settled.every(refusedByProvider);
  if (onlyProviderRefusals && settled[0]?.status === 'rejected') {
    throw settled[0].reason;
  }

  const decks = succeeded.flat();
  const nothingToShip = succeeded.length === 0 || totalCardCount(decks) === 0;
  if (nothingToShip && refusalAmong(settled)) {
    throw shownFailure(settled);
  }
  if (succeeded.length === 0) {
    const shownFailureIndex = failures.findIndex(
      ({ chunkIndex }) => !refusedByProvider(settled[chunkIndex])
    );
    const shown = failures[shownFailureIndex] ?? failures[0];
    const shownReason =
      shown == null ? undefined : rejectionReason(settled[shown.chunkIndex]);
    throw markedFileFailure(
      carryClaudeApiMarker(
        shownReason,
        new Error(shown?.reason ?? 'All Claude chunks failed')
      ),
      settled
    );
  }

  return decks;
}

type ChunkFileFailure = 'too_large' | 'no_text' | 'unreadable';

function fileFailureOf(reason: unknown): ChunkFileFailure | null {
  if (
    reason instanceof ClaudeLargeSectionError ||
    reason instanceof ClaudeTruncatedError
  ) {
    return 'too_large';
  }
  if (
    reason instanceof EmptyContentError ||
    reason instanceof ImageOnlyContentError
  ) {
    return 'no_text';
  }
  if (reason instanceof ClaudeParseError) return 'unreadable';
  return null;
}

// The chunk runner throws a plain Error with the first failure's text, which
// callers rely on (the PDF password retry keeps the raw text out of replies).
// When every chunk failed for a reason that belongs to the file, the error
// also names that reason, so an upload of several files can leave the file
// out instead of failing.
function markedFileFailure(
  error: Error,
  settled: PromiseSettledResult<unknown>[]
): Error {
  const reasons = settled.flatMap((r) =>
    r.status === 'rejected' ? [fileFailureOf(r.reason)] : []
  );
  if (reasons.length === 0 || reasons.some((reason) => reason == null)) {
    return error;
  }
  return Object.assign(error, { chunkFileFailure: reasons[0] });
}

// What a conversion that shipped nothing answers with: the refusal by class,
// or any other failure as the plain error every caller has always received.
// A refusal belongs to the file as much as an unreadable answer does, so when
// every failure was one or the other the error still names the file's reason
// and an upload of several files can leave the file out.
function shownFailure(settled: PromiseSettledResult<unknown>[]): Error {
  const failure = failureToShow(settled);
  if (failure instanceof ClaudeRefusalError) return failure;
  const error = carryClaudeApiMarker(failure, new Error(failure.message));
  const shownReason = fileFailureOf(failure);
  const everyFailureIsTheFile = settled.every(
    (r) =>
      r.status === 'fulfilled' ||
      r.reason instanceof ClaudeRefusalError ||
      fileFailureOf(r.reason) != null
  );
  return shownReason != null && everyFailureIsTheFile
    ? Object.assign(error, { chunkFileFailure: shownReason })
    : error;
}

// splitByHeadings is content-driven and unbounded — a document whose whole
// body sits under one heading arrives as a single chunk of hundreds of KB,
// which can only ever truncate and cascade through the halves retry (the
// 2026-08-16 spend spike's worst offender). Oversized section bodies are
// re-split to the same budget the default path uses.
function headingDrivenChunks(
  headings: ReturnType<typeof detect>
): Array<{ anchor: string; bodyChunk: string }> {
  return splitByHeadings(headings).flatMap((chunk) =>
    chunkHtmlByDetails(chunk.bodyChunk).map((bodyChunk) => ({
      anchor: chunk.anchor,
      bodyChunk,
    }))
  );
}

type ChunkPlan =
  | {
      kind: 'heading-driven';
      headingCount: number;
      chunks: Array<{ anchor: string; bodyChunk: string }>;
    }
  | { kind: 'default'; chunks: string[] };

function planChunks(
  strippedContent: string,
  cardStyle: string | undefined
): ChunkPlan {
  if (cardStyle === 'heading-driven') {
    const headings = detect('html', strippedContent);
    if (headings.length > 0) {
      return {
        kind: 'heading-driven',
        headingCount: headings.length,
        chunks: headingDrivenChunks(headings),
      };
    }
  }
  return { kind: 'default', chunks: chunkHtmlByDetails(strippedContent) };
}

// Chunks are sent in parallel and each named its deck without seeing the
// others, so one document came back as several top-level decks split by chunk
// position. A document sent as several chunks gets one name, chosen before
// the chunks go out and given to every chunk; a single chunk keeps its request
// unchanged, and only a truncation split of it names the halves.
interface DocumentDeckNaming {
  names: ChunkDeckNames;
  rooting: DocumentDeckRooting;
}

async function generateDeckInfoFromPdfImagesFor(
  htmlContent: string,
  pdfImageFallback: PdfImageFallbackContext,
  userInstructions: string | undefined,
  onProgress: ((step: string) => void) | undefined,
  options: GenerateDeckInfoOptions
): Promise<DeckInfo[]> {
  // The per-page vision path intentionally bypasses comprehensive, cardStyle,
  // cardSize, and fieldMapping — carrying them here is deferred to a tracking issue.
  // Loaded dynamically: generateDeckInfoFromPdfImages imports back from this
  // module, so a static import would form a require-time cycle.
  const { generateDeckInfoFromPdfImages } =
    await import('./generateDeckInfoFromPdfImages');
  return generateDeckInfoFromPdfImages(
    htmlContent,
    pdfImageFallback,
    userInstructions,
    onProgress,
    options.userId,
    options.requestId,
    options.anonymousPassId,
    options.aiGift,
    options.boughtCredits,
    options.agreedAiProvider,
    options.onStoppedByProvider
  );
}

// Every chunk and page of a document is a document part, so it keeps waiting
// for a hold while the account's calls keep finishing.
export function generateDeckInfo(
  ...args: Parameters<typeof generateDocumentDeckInfo>
): Promise<DeckInfo[]> {
  return runAsDocumentPart(() => generateDocumentDeckInfo(...args));
}

// The vision path reads image bytes off disk that the cache key does not
// capture, so it is never cached — only the text path, whose entire input is
// the HTML plus the settings folded into the key, is safe to serve from cache.
async function generateDocumentDeckInfo(
  htmlContent: string,
  availableMediaFiles: string[],
  userInstructions?: string,
  onProgress?: (step: string) => void,
  cardStyle?: string,
  cardSize?: string,
  fieldMapping?: FieldMapping,
  options?: GenerateDeckInfoOptions
): Promise<DeckInfo[]> {
  refuseHtmlTooLargeToReadInProcess(htmlContent, options?.tagWorkBudget);
  if (options?.pdfImageFallback) {
    return generateDeckInfoFromPdfImagesFor(
      htmlContent,
      options.pdfImageFallback,
      userInstructions,
      onProgress,
      options
    );
  }

  const provider = await resolveCardModelProvider(
    uploadAiSubjectOf(options?.userId ?? null, options?.agreedAiProvider),
    getAnthropicClient()
  );
  return generateTextDeckInfo(
    provider,
    htmlContent,
    availableMediaFiles,
    userInstructions,
    onProgress,
    cardStyle,
    cardSize,
    fieldMapping,
    options
  );
}

// Only for the provider quality-check script's text path: it skips the size
// refusal and the PDF image fallback, so never wire it into a request path.
export function generateDeckInfoWithProvider(
  provider: CardModelProvider,
  ...args: Parameters<typeof generateDocumentDeckInfo>
): Promise<DeckInfo[]> {
  return runAsDocumentPart(() => generateTextDeckInfo(provider, ...args));
}

async function generateTextDeckInfo(
  resolvedProvider: CardModelProvider,
  htmlContent: string,
  availableMediaFiles: string[],
  userInstructions?: string,
  onProgress?: (step: string) => void,
  cardStyle?: string,
  cardSize?: string,
  fieldMapping?: FieldMapping,
  options?: GenerateDeckInfoOptions
): Promise<DeckInfo[]> {
  let stoppedByProvider = false;
  const provider = watchProviderRefusals(resolvedProvider, () => {
    stoppedByProvider = true;
  });
  const document = await readHtmlOffThread(
    'claudeDocument',
    htmlContent,
    conversionReadOwner('claudeDocument', options)
  );
  const plan = planChunks(document.stripped, cardStyle);
  const chosenDeckName = chooseDocumentDeckName(
    document.titles,
    options?.sourceFileName
  );
  const chunked = plan.chunks.length > 1;
  const documentDeckName = chunked ? chosenDeckName?.name : undefined;
  // A single chunk's cache key holds no name, so the halves of its max_tokens
  // split are only named from the content, never from the file name.
  const halvesDeckName =
    chunked || chosenDeckName?.fromFileName === true
      ? documentDeckName
      : chosenDeckName?.name;
  const naming: DocumentDeckNaming = {
    names: { chunk: documentDeckName, halves: halvesDeckName },
    rooting:
      chunked && plan.kind === 'default' && documentDeckName == null
        ? createUnnamedDocumentRooting()
        : createDocumentDeckRooting(),
  };

  let missingSections = false;
  const computeUncached = () =>
    generateDeckInfoUncached(
      htmlContent,
      document,
      plan,
      naming,
      availableMediaFiles,
      userInstructions,
      onProgress,
      cardStyle,
      cardSize,
      fieldMapping,
      options,
      () => {
        missingSections = true;
      },
      provider
    );
  const compute = async () => {
    const decks = await computeUncached();
    if (stoppedByProvider) options?.onStoppedByProvider?.();
    return decks;
  };

  const store = options?.conversionResultCache;
  if (store == null) {
    return compute();
  }

  return withConversionResultCache(
    store,
    {
      content: htmlContent,
      mediaFiles: availableMediaFiles,
      userInstructions,
      cardStyle,
      cardSize,
      fieldMapping,
      comprehensive: options?.comprehensive,
      isPaying: options?.isPaying,
      provider: provider.id,
      model: provider.cardModel,
      promptVersion: promptVersionFor(provider),
      documentDeckName,
    },
    compute,
    () => !missingSections && !stoppedByProvider
  );
}

async function generateDeckInfoUncached(
  htmlContent: string,
  document: PreparedDocument,
  plan: ChunkPlan,
  naming: DocumentDeckNaming,
  availableMediaFiles: string[],
  userInstructions: string | undefined,
  onProgress: ((step: string) => void) | undefined,
  cardStyle: string | undefined,
  cardSize: string | undefined,
  fieldMapping: FieldMapping | undefined,
  options: GenerateDeckInfoOptions | undefined,
  onPartial: () => void,
  provider: CardModelProvider
): Promise<DeckInfo[]> {
  const t0 = Date.now();

  await assertAiBudget(aiSubjectOf(options));

  if (document.imageOnly) {
    console.info('[Claude] Skipping conversion: image-only input', {
      originalBytes: htmlContent.length,
    });
    throw new ImageOnlyContentError();
  }

  const strippedContent = document.stripped;
  console.log('[Claude] stripHtmlBoilerplate', {
    originalBytes: htmlContent.length,
    strippedBytes: strippedContent.length,
    savedBytes: htmlContent.length - strippedContent.length,
    savedPct:
      htmlContent.length > 0
        ? (
            ((htmlContent.length - strippedContent.length) /
              htmlContent.length) *
            100
          ).toFixed(1) + '%'
        : 'N/A',
    prepareMs: document.durationMs,
  });

  const floorV1Active =
    options?.comprehensive === true && options?.isPaying === true;
  const attribution: SpendAttribution = {
    ...spendAttributionOf(options),
    documentId: randomUUID(),
  };

  const callChunk =
    (i: number, total: number, section: string): ChunkCall =>
    (content, deckName) =>
      rootedAnswer(
        withAiBudget(aiSubjectOf(options), () =>
          generateDeckInfoFromChunk(
            provider,
            content,
            availableMediaFiles,
            userInstructions,
            i,
            total,
            onProgress,
            cardStyle,
            cardSize,
            fieldMapping,
            undefined,
            attribution,
            deckName == null ? undefined : sectionDeckName(deckName, section)
          )
        ),
        (decks) => naming.rooting.root(decks, deckName, section)
      );

  if (plan.kind === 'heading-driven') {
    const chunks = plan.chunks;
    console.log('[Claude] heading-driven chunks', {
      headingCount: plan.headingCount,
      chunkCount: chunks.length,
    });
    const deckInfo = await runRootedChunks(
      naming,
      chunks.map(
        (chunk, i) => () =>
          runChunkWithTruncationRetry(
            `<h1>${chunk.anchor}</h1>\n${chunk.bodyChunk}`,
            callChunk(i, chunks.length, chunk.anchor),
            { onPartial },
            naming.names
          )
      ),
      onPartial
    );
    console.log('[Claude] All heading-driven chunks done', {
      documentId: attribution.documentId,
      totalDecks: deckInfo.length,
      totalCards: deckInfo.reduce((sum, d) => sum + d.cards.length, 0),
      totalMs: Date.now() - t0,
    });
    return deckInfo;
  }

  if (cardStyle === 'heading-driven') {
    console.log('[Claude] heading-driven:fallback', {
      reason: 'no headings detected',
      strippedBytes: strippedContent.length,
    });
  }

  const chunks = plan.chunks;
  console.log('[Claude] Chunked HTML', {
    chunks: chunks.length,
    strippedBytes: strippedContent.length,
  });

  if (floorV1Active) {
    const result = await runFloorV1(
      chunks,
      availableMediaFiles,
      userInstructions,
      onProgress,
      cardStyle,
      cardSize,
      fieldMapping,
      attribution,
      naming,
      onPartial,
      provider
    );
    const deckInfo = result.deckInfo;
    const elapsedMs = Date.now() - t0;
    const cardCount = totalCardCount(deckInfo);
    const costUsd = computeCostUsd(result.usages, provider.cardModel);
    console.log('[Claude] All chunks done (floor v1)', {
      documentId: attribution.documentId,
      totalDecks: deckInfo.length,
      totalCards: cardCount,
      topUpRounds: result.topUpRounds,
      costUsd,
      totalMs: elapsedMs,
    });
    track('ai_conversion_completed', {
      userId: options?.userId ?? null,
      props: {
        card_count: cardCount,
        chunks: chunks.length,
        top_up_rounds: result.topUpRounds,
        cost_usd: costUsd,
        elapsed_ms: elapsedMs,
        comprehensive: true,
        ...(result.clampedFrom != null
          ? { clamped_from: result.clampedFrom }
          : {}),
      },
    });
    return deckInfo;
  }

  const deckInfo = await runRootedChunks(
    naming,
    chunks.map(
      (chunk, i) => () =>
        runChunkWithTruncationRetry(
          chunk,
          callChunk(i, chunks.length, ''),
          { onPartial },
          naming.names
        )
    ),
    onPartial
  );
  console.log('[Claude] All chunks done', {
    documentId: attribution.documentId,
    totalDecks: deckInfo.length,
    totalCards: deckInfo.reduce((sum, d) => sum + d.cards.length, 0),
    totalMs: Date.now() - t0,
  });

  return deckInfo;
}

interface FloorV1Result {
  deckInfo: DeckInfo[];
  usages: ChunkUsage[];
  topUpRounds: number;
  clampedFrom?: number;
}

async function runFloorV1(
  chunks: string[],
  availableMediaFiles: string[],
  userInstructions: string | undefined,
  onProgress: ((step: string) => void) | undefined,
  cardStyle: string | undefined,
  cardSize: string | undefined,
  fieldMapping: FieldMapping | undefined,
  attribution: SpendAttribution | undefined,
  naming: DocumentDeckNaming,
  onPartial: () => void,
  provider: CardModelProvider
): Promise<FloorV1Result> {
  const tStart = Date.now();
  const usages: ChunkUsage[] = [];
  const collect = (usage: ChunkUsage) => usages.push(usage);
  const bounds = resolveFloorV1Bounds(cardSize);

  // A declined chunk is declined again, so top-ups never resend it, and a
  // chunk counts as declined when either of its truncation halves was.
  const refusedChunks = new Set<number>();
  const firstRoundResults = await runWithSemaphore(
    chunks.map(
      (chunk, i) => () =>
        runChunkWithTruncationRetry(
          chunk,
          (content, deckName) =>
            rootedAnswer(
              withAiBudget(aiSubjectOf(attribution), () =>
                generateDeckInfoFromChunk(
                  provider,
                  content,
                  availableMediaFiles,
                  userInstructions,
                  i,
                  chunks.length,
                  onProgress,
                  cardStyle,
                  cardSize,
                  fieldMapping,
                  collect,
                  attribution,
                  deckName
                )
              ),
              (decks) => naming.rooting.root(decks, deckName)
            ),
          { onPartial, onHalfRefused: () => refusedChunks.add(i) },
          naming.names
        ).then((decks) => stampChunkIndex(decks, i))
    ),
    FLOOR_V1_MAX_PARALLEL
  );
  const settledRounds: PromiseSettledResult<DeckInfo[]>[] = [
    ...firstRoundResults,
  ];

  const initialDecks: DeckInfo[] = [];
  firstRoundResults.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      initialDecks.push(...r.value);
    } else {
      if (losesSection(r.reason)) onPartial();
      if (r.reason instanceof ClaudeRefusalError) refusedChunks.add(i);
      console.warn('[Claude] floor v1 chunk failed', {
        chunkIndex: i,
        reason: String(r.reason),
      });
    }
  });

  if (settledTrippedOnCredits(firstRoundResults)) {
    throw rootedSalvage(naming, decksBeforeTrip(firstRoundResults));
  }

  let merged = mergeDeckInfoArrays(initialDecks);
  let topUpRounds = 0;

  while (
    topUpRounds < FLOOR_V1_MAX_TOPUP_ROUNDS &&
    totalCardCount(merged) < bounds.floor &&
    Date.now() - tStart < FLOOR_V1_TOPUP_BUDGET_MS
  ) {
    const beforeCount = totalCardCount(merged);
    const perChunkCounts = cardCountByChunk(merged, chunks.length);
    const targetChunks = thinnestQuartileIndices(perChunkCounts, refusedChunks);
    if (targetChunks.length === 0) break;
    const existingFronts = collectExistingFronts(merged);
    const topUpInstruction = buildTopUpInstruction(existingFronts, cardSize);
    const combinedInstructions = userInstructions
      ? `${userInstructions}\n\n${topUpInstruction}`
      : topUpInstruction;

    const topUpResults = await runWithSemaphore(
      targetChunks.map(
        (idx) => () =>
          runChunkWithTruncationRetry(
            chunks[idx],
            (content, deckName) =>
              rootedAnswer(
                withAiBudget(aiSubjectOf(attribution), () =>
                  generateDeckInfoFromChunk(
                    provider,
                    content,
                    availableMediaFiles,
                    combinedInstructions,
                    idx,
                    chunks.length,
                    onProgress,
                    cardStyle,
                    cardSize,
                    fieldMapping,
                    collect,
                    attribution,
                    deckName
                  )
                ),
                (decks) => naming.rooting.root(decks, deckName)
              ),
            {
              onPartial: () => {},
              onHalfRefused: () => refusedChunks.add(idx),
            },
            naming.names
          ).then((decks) => stampChunkIndex(decks, idx))
      ),
      FLOOR_V1_MAX_PARALLEL
    );
    settledRounds.push(...topUpResults);

    const newDecks: DeckInfo[] = [];
    topUpResults.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        newDecks.push(...r.value);
      } else {
        if (r.reason instanceof ClaudeRefusalError) {
          refusedChunks.add(targetChunks[i]);
        }
        console.warn('[Claude] floor v1 top-up chunk failed', {
          chunkIndex: targetChunks[i],
          reason: String(r.reason),
          round: topUpRounds + 1,
        });
      }
    });

    if (settledTrippedOnCredits(topUpResults)) {
      throw rootedSalvage(naming, [
        ...initialDecks,
        ...decksBeforeTrip(topUpResults),
      ]);
    }

    merged = mergeDeckInfoArrays([...initialDecks, ...newDecks]);
    initialDecks.push(...newDecks);
    topUpRounds += 1;

    if (totalCardCount(merged) <= beforeCount) {
      console.log('[Claude] floor v1 top-up stopped: zero net-new cards', {
        round: topUpRounds,
      });
      break;
    }
  }

  if (totalCardCount(merged) === 0 && refusalAmong(settledRounds)) {
    throw shownFailure(settledRounds);
  }

  let clampedFrom: number | undefined;
  const preClampCount = totalCardCount(merged);
  if (preClampCount > bounds.ceiling) {
    merged = thinDecksToCeiling(merged, bounds.ceiling);
    clampedFrom = preClampCount;
    const keptCards = totalCardCount(merged);
    console.log('[Claude] floor v1 ceiling thin', {
      preClampCount,
      ceiling: bounds.ceiling,
      keptCards,
      trimmedCards: preClampCount - keptCards,
      chunksRepresented: cardCountByChunk(merged, chunks.length).filter(
        (count) => count > 0
      ).length,
      totalChunks: chunks.length,
    });
  }

  return {
    deckInfo: mergeDeckInfoArrays(naming.rooting.finish(merged)),
    usages,
    topUpRounds,
    clampedFrom,
  };
}

function chunkKeyOf(card: CardInfo): number {
  return card.chunkIndex ?? -1;
}

function evenlySpacedIndices(length: number, keep: number): number[] {
  if (keep <= 0) return [];
  if (keep >= length) return Array.from({ length }, (_, i) => i);
  const indices: number[] = [];
  for (let j = 0; j < keep; j++) {
    indices.push(Math.floor((j * length) / keep));
  }
  return indices;
}

// Decide how many cards to keep from each chunk when the total overruns the
// ceiling. Every chunk that produced cards keeps at least one so the end of a
// long document is never dropped wholesale; the rest of the budget is handed
// out in proportion to each chunk's card count by the largest-remainder method,
// capped at the chunk's own count and tie-broken by chunk order so the result
// is deterministic. When the ceiling is smaller than the number of chunks the
// keepers are spread evenly across the document rather than taken from the
// front.
export function allocateCeilingKeepCounts(
  counts: number[],
  ceiling: number
): number[] {
  const keep = new Array<number>(counts.length).fill(0);
  const nonEmpty = counts
    .map((count, index) => ({ count, index }))
    .filter((entry) => entry.count > 0)
    .map((entry) => entry.index);

  if (ceiling <= nonEmpty.length) {
    for (const index of sampleEvenly(nonEmpty, ceiling)) keep[index] = 1;
    return keep;
  }

  for (const index of nonEmpty) keep[index] = 1;

  const headroom = counts.map((count, index) => count - keep[index]);
  const totalHeadroom = headroom.reduce((sum, value) => sum + value, 0);
  let budget = Math.min(ceiling - nonEmpty.length, totalHeadroom);
  if (budget <= 0) return keep;

  const ideal = headroom.map((value) => (value / totalHeadroom) * budget);
  const extra = ideal.map((value) => Math.floor(value));
  let leftover = budget - extra.reduce((sum, value) => sum + value, 0);

  const byRemainder = ideal
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const { index } of byRemainder) {
    if (leftover <= 0) break;
    if (extra[index] < headroom[index]) {
      extra[index] += 1;
      leftover -= 1;
    }
  }
  for (let index = 0; index < counts.length && leftover > 0; index++) {
    while (extra[index] < headroom[index] && leftover > 0) {
      extra[index] += 1;
      leftover -= 1;
    }
  }

  for (let index = 0; index < counts.length; index++)
    keep[index] += extra[index];
  return keep;
}

// Thin an overrun deck set down to the ceiling by dropping cards evenly across
// the document's chunks instead of truncating in chunk order. The old clamp
// kept cards front to back and emptied every chunk past the ceiling, cutting
// the end of long documents; this keeps a balanced sample from each chunk so
// every section stays represented. Deterministic: no randomness, same input
// yields the same kept cards.
export function thinDecksToCeiling(
  decks: DeckInfo[],
  ceiling: number
): DeckInfo[] {
  if (totalCardCount(decks) <= ceiling && ceiling > 0) return decks;

  const chunkKeys: number[] = [];
  const cardsByChunk = new Map<number, CardInfo[]>();
  for (const deck of decks) {
    for (const card of deck.cards) {
      const key = chunkKeyOf(card);
      let bucket = cardsByChunk.get(key);
      if (!bucket) {
        bucket = [];
        cardsByChunk.set(key, bucket);
        chunkKeys.push(key);
      }
      bucket.push(card);
    }
  }
  chunkKeys.sort((a, b) => a - b);

  const counts = chunkKeys.map((key) => cardsByChunk.get(key)!.length);
  const keepCounts = allocateCeilingKeepCounts(counts, ceiling);

  const kept = new Set<CardInfo>();
  chunkKeys.forEach((key, i) => {
    const bucket = cardsByChunk.get(key)!;
    for (const index of evenlySpacedIndices(bucket.length, keepCounts[i])) {
      kept.add(bucket[index]);
    }
  });

  return decks.map((deck) => ({
    ...deck,
    cards: deck.cards.filter((card) => kept.has(card)),
  }));
}

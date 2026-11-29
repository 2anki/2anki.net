import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { escapeAttribute } from '../notion-render/escape';
import { ANKI_MATH_FRAGMENT } from './ankiMathFragment';
import { VisionMediaType } from './countVisionTokens';
import { recordClaudeUsage } from './recordClaudeUsage';
import type { AiGiftMode } from './aiCredits/gift/giftBalance';
import {
  AiCreditsExhaustedError,
  assertAiBudget,
  withAiBudget,
} from './aiSpendGuard';
import {
  ClaudeRefusalError,
  AiCreditsTrippedWithSalvage,
  DeckInfo,
  EMPTY_CONTENT_UPLOAD_MESSAGE,
  EmptyContentError,
  PdfImageFallbackContext,
  expandCompactDeckInfo,
  getAnthropicClient,
  mergeDeckInfoArrays,
  parseDeckResponse,
  safeDecodeURIComponent,
} from './ClaudeService';

type CompactDeck = ReturnType<typeof parseDeckResponse>[number];

const PDF_PAGE_VISION_MAX_TOKENS = 16384;
const PDF_PAGE_VISION_RETRY_MAX_TOKENS = 32768;
const PDF_PAGE_VISION_CONCURRENCY = 4;

const MEDIA_TYPE_BY_EXT: Record<string, VisionMediaType> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function buildPdfPageVisionPrompt(userInstructions?: string): string {
  const extra = userInstructions?.trim()
    ? `\n\nAdditional instructions:\n${userInstructions.trim()}`
    : '';
  return `This image is one page of a study document whose text layer could not be extracted. Read the page and extract Anki flashcards from everything on it.

Output ONLY a compact JSON array. Format (nothing else — no markdown, no explanation):
[{"deck":"Deck Name","cards":[{"q":"front text","a":"back text","tags":["topic_tag"]}]}]

Rules:
- Each card tests one atomic fact, definition, or concept
- Q is the question or term, A is the answer or definition
- Work through the entire page — every heading, term, definition, table row, and list item is a card candidate
- Preserve important formatting but keep cards concise
- Use the page's title or subject as the deck name if one is visible
- Add 1–3 short lowercase snake_case topic tags per card, drawn from the actual content
- Never invent content — only use what is legible on the page
- If the page holds no readable study content, return an empty array []${extra}

${ANKI_MATH_FRAGMENT}`;
}

interface ResolvedPageImage {
  data: string;
  mediaType: VisionMediaType;
  relPath: string;
}

function isRemoteOrInlineSrc(src: string): boolean {
  return (
    src.startsWith('http://') ||
    src.startsWith('https://') ||
    src.startsWith('data:')
  );
}

function resolvePageImages(
  html: string,
  mediaBaseDir: string
): ResolvedPageImage[] {
  const $ = cheerio.load(html);
  const baseDir = path.resolve(mediaBaseDir);
  const images: ResolvedPageImage[] = [];
  const seen = new Set<string>();

  $('img[src]').each((_, el) => {
    const rawSrc = $(el).attr('src') ?? '';
    if (!rawSrc || isRemoteOrInlineSrc(rawSrc)) return;

    // A job restarted from HTML written before page links were encoded can
    // hold a bare % (50% done.pdf); that link is the path as written.
    const decoded = safeDecodeURIComponent(rawSrc);
    const resolved = path.resolve(baseDir, decoded);
    if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
      return;
    }
    if (seen.has(resolved)) return;
    seen.add(resolved);

    const mediaType = MEDIA_TYPE_BY_EXT[path.extname(resolved).toLowerCase()];
    if (!mediaType) return;

    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(resolved);
    } catch {
      return;
    }
    // Split on the platform's own separator: on Linux a backslash is part of a
    // file name (Cell\Biology.pdf), and turning it into / would point at a
    // folder that does not exist, or one outside the workspace.
    const relPath = path.relative(baseDir, resolved).split(path.sep).join('/');
    images.push({ data: bytes.toString('base64'), mediaType, relPath });
  });

  return images;
}

// The media matcher decodes every reference once (it expects an <img src>),
// so the page's path goes in encoded: a page named after an upload such as
// "Lecture%203.pdf" would otherwise decode to a file that does not exist.
function asMediaReference(relPath: string): string {
  return relPath.split('/').map(encodeURIComponent).join('/');
}

export function attachPageImageToCompactDecks(
  decks: CompactDeck[],
  relPath: string
): CompactDeck[] {
  const reference = asMediaReference(relPath);
  const imageTag = `<br><img src="${escapeAttribute(reference)}" style="max-width:100%;max-height:320px;height:auto;">`;
  return decks.map((deck) => ({
    ...deck,
    cards: deck.cards.map((card) => ({
      ...card,
      media: [reference],
      a: `${card.a ?? ''}${imageTag}`,
    })),
  }));
}

async function visionCardsForPage(
  image: ResolvedPageImage,
  prompt: string,
  pageIndex: number,
  userId?: number | null,
  requestId?: string,
  anonymousPassId?: number | null
): Promise<CompactDeck[]> {
  const client = getAnthropicClient();

  // Streamed because the SDK refuses a non-streaming request at the retry's
  // max_tokens before sending it (#5227).
  const callVision = (maxTokens: number) =>
    client.messages
      .stream({
        model: 'claude-sonnet-5',
        max_tokens: maxTokens,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: image.mediaType,
                  data: image.data,
                },
              },
              // Breakpoint after the image: the truncation retry re-sends this
              // exact page at a larger max_tokens (which does not invalidate the
              // cache), so the image tokens come back as a 0.1x cache read
              // instead of being re-billed in full (#4188).
              {
                type: 'text',
                text: prompt,
                cache_control: { type: 'ephemeral' },
              },
            ],
          },
        ],
      })
      .finalMessage();

  let response = await callVision(PDF_PAGE_VISION_MAX_TOKENS);
  const calls = [response];
  if (response.stop_reason === 'max_tokens') {
    console.warn('[Claude] PDF page vision truncated, retrying', {
      pageIndex,
      maxTokens: PDF_PAGE_VISION_MAX_TOKENS,
      retryMaxTokens: PDF_PAGE_VISION_RETRY_MAX_TOKENS,
    });
    try {
      response = await callVision(PDF_PAGE_VISION_RETRY_MAX_TOKENS);
    } catch (error) {
      // The truncated first try was answered, so it is recorded and billed
      // even when the retry never comes back.
      recordClaudeUsage({
        surface: 'pdf_page_vision',
        model: calls[0].model,
        usage: calls[0].usage,
        userId,
        anonymousPassId,
        requestId,
      });
      throw error;
    }
    calls.push(response);
  }
  // A page Claude declined without writing anything usable is never billed,
  // its truncated first try included: the page as a whole was refused.
  const salvaged =
    response.stop_reason === 'refusal'
      ? cardsWrittenBeforeDeclining(response, pageIndex)
      : [];
  const salvagedCards = salvaged.reduce(
    (sum, deck) => sum + deck.cards.length,
    0
  );
  const billable = !(response.stop_reason === 'refusal' && salvagedCards === 0);
  for (const call of calls) {
    recordClaudeUsage({
      surface: 'pdf_page_vision',
      model: call.model,
      usage: call.usage,
      userId,
      anonymousPassId,
      requestId,
      billable,
    });
  }

  // A declined page is declined again, so a refusal is never retried (the
  // retry above runs only on max_tokens, and its answer can be a refusal too).
  // Cards Claude wrote before it stopped still ship, as on the text path.
  if (response.stop_reason === 'refusal') {
    console.warn('[Claude] Claude declined the page', {
      pageIndex,
      salvagedCards,
    });
    if (salvagedCards > 0) return salvaged;
    throw new ClaudeRefusalError();
  }

  const { raw, cleaned } = pageText(response);

  try {
    return parseDeckResponse(cleaned, raw, pageIndex, response.stop_reason);
  } catch (err) {
    console.warn('[Claude] PDF page vision parse failed; skipping page', {
      pageIndex,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

function pageText(response: { content: Array<{ type: string }> }): {
  raw: string;
  cleaned: string;
} {
  const raw = response.content
    .filter((b) => b.type === 'text')
    .map((b) => (b as { type: 'text'; text: string }).text)
    .join('');
  return { raw, cleaned: raw.replace(/```json|```/g, '').trim() };
}

function cardsWrittenBeforeDeclining(
  response: { content: Array<{ type: string }> },
  pageIndex: number
): ReturnType<typeof parseDeckResponse> {
  const { raw, cleaned } = pageText(response);
  if (cleaned === '') return [];
  try {
    return parseDeckResponse(cleaned, raw, pageIndex, 'refusal');
  } catch {
    return [];
  }
}

interface PageVisionResult {
  compactDecks: CompactDeck[];
  tripped: boolean;
  failures: unknown[];
}

async function runPagesWithConcurrency(
  images: ResolvedPageImage[],
  prompt: string,
  attachPageImages: boolean,
  onProgress?: (step: string) => void,
  userId?: number | null,
  requestId?: string,
  anonymousPassId?: number | null,
  aiGift?: AiGiftMode | null,
  boughtCredits?: boolean
): Promise<PageVisionResult> {
  const compactDecks: CompactDeck[] = [];
  const failures: unknown[] = [];
  let tripped = false;
  let cursor = 0;

  // A page that fails terminally used to reject its worker, which rejected the
  // whole Promise.all and discarded every page already converted — while the
  // remaining workers kept paying for pages the caller would never see. Each
  // page now stands on its own; the caller decides what to do with a total loss.
  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= images.length) return;
      onProgress?.(`claude:vision:page:${index + 1}:${images.length}`);
      try {
        const decks = await withAiBudget(
          { userId, anonymousPassId, aiGift, boughtCredits },
          () =>
            visionCardsForPage(
              images[index],
              prompt,
              index,
              userId,
              requestId,
              anonymousPassId
            )
        );
        const attributed = attachPageImages
          ? attachPageImageToCompactDecks(decks, images[index].relPath)
          : decks;
        compactDecks.push(...attributed);
      } catch (err) {
        // A credit trip is not a page failure — it means the balance ran out
        // mid-run. Flag it so the caller ships the pages produced so far with
        // the credits warning instead of masking it as a partial success.
        if (err instanceof AiCreditsExhaustedError) {
          tripped = true;
          continue;
        }
        failures.push(err);
        console.warn('[Claude] PDF page vision failed; keeping other pages', {
          pageIndex: index,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const workerCount = Math.min(PDF_PAGE_VISION_CONCURRENCY, images.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (!tripped && failures.length === images.length && failures.length > 0) {
    throw failureToShow(failures);
  }
  if (failures.length > 0) {
    console.warn('[Claude] PDF image fallback: some pages failed', {
      failedPages: failures.length,
      pageCount: images.length,
    });
  }
  return { compactDecks, tripped, failures };
}

// A refusal says to change the file; any other failure can pass on another
// try, so it is shown whenever one happened.
function failureToShow(failures: unknown[]): unknown {
  return (
    failures.find((failure) => !(failure instanceof ClaudeRefusalError)) ??
    failures[0]
  );
}

export async function generateDeckInfoFromPdfImages(
  htmlContent: string,
  context: PdfImageFallbackContext,
  userInstructions?: string,
  onProgress?: (step: string) => void,
  userId?: number | null,
  requestId?: string,
  anonymousPassId?: number | null,
  aiGift?: AiGiftMode | null,
  boughtCredits?: boolean
): Promise<DeckInfo[]> {
  const t0 = Date.now();
  await assertAiBudget({ userId, anonymousPassId, aiGift, boughtCredits });
  const images = resolvePageImages(htmlContent, context.mediaBaseDir);

  if (images.length === 0) {
    console.warn('[Claude] PDF image fallback: no resolvable page images', {
      mediaBaseDir: context.mediaBaseDir,
    });
    throw new EmptyContentError(EMPTY_CONTENT_UPLOAD_MESSAGE);
  }

  console.log('[Claude] PDF image fallback: routing pages to vision', {
    pageCount: images.length,
  });

  const attachPageImages = context.attachPageImages ?? true;
  const prompt = buildPdfPageVisionPrompt(userInstructions);
  const { compactDecks, tripped, failures } = await runPagesWithConcurrency(
    images,
    prompt,
    attachPageImages,
    onProgress,
    userId,
    requestId,
    anonymousPassId,
    aiGift,
    boughtCredits
  );
  const deckInfo = mergeDeckInfoArrays(
    expandCompactDeckInfo(
      compactDecks,
      images.map((i) => i.relPath),
      null
    )
  );
  const totalCards = deckInfo.reduce((sum, d) => sum + d.cards.length, 0);

  console.log('[Claude] PDF image fallback: vision done', {
    pageCount: images.length,
    totalDecks: deckInfo.length,
    totalCards,
    tripped,
    totalMs: Date.now() - t0,
  });

  // The credit guard tripped partway through the pages: propagate the trip
  // carrying the cards produced so far so the upload attaches the credits
  // warning instead of shipping a silent partial deck.
  if (tripped) {
    throw new AiCreditsTrippedWithSalvage(deckInfo);
  }

  if (totalCards === 0) {
    // A declined page is why nothing came back, not a scan without text.
    if (failures.some((failure) => failure instanceof ClaudeRefusalError)) {
      throw failureToShow(failures);
    }
    throw new EmptyContentError(EMPTY_CONTENT_UPLOAD_MESSAGE);
  }

  return deckInfo;
}

import { createHash } from 'node:crypto';

import type { CardModelProviderId } from './providers/CardModelProvider';

export interface ConversionCacheKeyInput {
  content: string;
  mediaFiles: string[];
  userInstructions?: string;
  cardStyle?: string;
  cardSize?: string;
  fieldMapping?: unknown;
  comprehensive?: boolean;
  isPaying?: boolean;
  provider: CardModelProviderId;
  model: string;
  promptVersion: string;
  documentDeckName?: string;
}

export interface ConversionResultCacheSave<T> {
  key: string;
  result: T;
  model: string;
  promptVersion: string;
}

export interface ConversionResultCacheStore<T> {
  get(key: string): Promise<T | undefined>;
  save(entry: ConversionResultCacheSave<T>): Promise<void>;
}

function providerKeyPart(
  provider: CardModelProviderId
): CardModelProviderId | undefined {
  return provider === 'anthropic' ? undefined : provider;
}

function normalizeContent(content: string): string {
  return content.replace(/\r\n/g, '\n').trim();
}

export function buildConversionCacheKey(
  input: ConversionCacheKeyInput
): string {
  const canonical = JSON.stringify({
    // v:2 retires every v:1 entry, which stored card media as plain strings
    // before the #4809 image-bundling fix; a hit on one would both serve the
    // old broken output and crash the {path, name} consumers. The bump makes
    // those decks regenerate under the fix.
    v: 2,
    content: normalizeContent(input.content),
    mediaFiles: input.mediaFiles,
    userInstructions: input.userInstructions ?? '',
    cardStyle: input.cardStyle ?? '',
    cardSize: input.cardSize ?? '',
    fieldMapping: input.fieldMapping ?? null,
    comprehensive: input.comprehensive === true,
    isPaying: input.isPaying === true,
    model: input.model,
    promptVersion: input.promptVersion,
    // Dropped from the JSON when undefined, so a document sent as one chunk
    // keeps the key it had before chunked documents were given one deck name.
    documentDeckName: input.documentDeckName,
    // Dropped from the JSON for Anthropic, so the entries written before a
    // second provider existed keep their keys and stay valid.
    provider: providerKeyPart(input.provider),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

async function readConversionCache<T>(
  store: ConversionResultCacheStore<T>,
  key: string
): Promise<T | undefined> {
  try {
    return await store.get(key);
  } catch (error) {
    console.warn('[Claude] conversion cache read failed; converting fresh', {
      key: key.slice(0, 12),
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

async function writeConversionCache<T>(
  store: ConversionResultCacheStore<T>,
  entry: ConversionResultCacheSave<T>
): Promise<void> {
  try {
    await store.save(entry);
  } catch (error) {
    console.warn('[Claude] conversion cache write failed', {
      key: entry.key.slice(0, 12),
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function withConversionResultCache<T>(
  store: ConversionResultCacheStore<T> | undefined,
  keyInput: ConversionCacheKeyInput,
  compute: () => Promise<T>,
  mayCache: () => boolean = () => true
): Promise<T> {
  if (store == null) return compute();

  const key = buildConversionCacheKey(keyInput);
  const cached = await readConversionCache(store, key);
  if (cached != null) {
    console.log('[Claude] conversion cache hit', {
      key: key.slice(0, 12),
      provider: keyInput.provider,
      model: keyInput.model,
    });
    return cached;
  }

  const result = await compute();
  // A result missing some sections would answer every retry of the same file
  // with the same gaps, so only a complete one is kept.
  if (!mayCache()) {
    console.info(
      '[Claude] conversion result not cached: some sections failed',
      {
        key: key.slice(0, 12),
      }
    );
    return result;
  }
  await writeConversionCache(store, {
    key,
    result,
    model: keyInput.model,
    promptVersion: keyInput.promptVersion,
  });
  return result;
}

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

import {
  PhotoToFlashcardsUseCase,
  DEFAULT_PHOTO_DENSITY,
  DEFAULT_PHOTO_MODE,
  DEFAULT_PHOTO_CARD_STYLE,
  type PhotoDensity,
  type PhotoMode,
  type PhotoCardStyle,
  type PhotoToFlashcardsInput,
} from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  isPhotoOptionId,
  PHOTO_INSTRUCTION_MAX_CHARS,
  PHOTO_OPTION_IDS,
  type PhotoDirection,
  type PhotoOptionId,
} from '../usecases/imageOcclusion/photoOptions';
import type { VisionMediaType } from '../lib/claude/countVisionTokens';
import { buildContentDisposition } from '../lib/buildContentDisposition';
import { detectFileMime } from '../lib/detectFileMime';
import { isPaying } from '../lib/isPaying';
import {
  clientSafeMessage,
  isClaudeApiError,
} from '../lib/errors/internalFault';
import { sanitizeForLog } from '../lib/log/sanitizeForLog';
import { consentedChatProviderOf } from '../lib/claude/providers/chatConsent';

const ALLOWED_MEDIA_TYPES: VisionMediaType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
];
const ALLOWED_DENSITIES: PhotoDensity[] = ['sparse', 'balanced', 'dense'];
const ALLOWED_MODES: PhotoMode[] = ['generative', 'verbatim'];
const ALLOWED_CARD_STYLES: PhotoCardStyle[] = ['generative', 'heading-driven'];

// Which client sent the photo. Closed vocabulary - a client naming anything
// else is treated as unattributed rather than silently trusted, so the bucket
// can only shrink as clients are taught to declare themselves.
//
// A Map, not an object literal: an object indexed by a client-supplied string
// resolves through Object.prototype, so source="toString" returns a Function
// rather than undefined and that Function lands in the analytics event this
// code exists to make trustworthy. A Map only ever sees its own keys.
const PHOTO_CLIENT_SURFACE = new Map<string, string>([
  ['web', 'photo_to_deck_web'],
  // The native app sends its platform (Laer-Smart/2anki.app#84).
  ['ios', 'photo_to_deck_ios'],
  ['macos', 'photo_to_deck_macos'],
]);

// Until #4603 this route passed no surface at all, so every call through it
// landed on the use case's 'photo_to_deck' default - which read like a real
// surface while meaning "we don't know", and that is exactly what made the
// photo-to-deck usage numbers unreadable. An honest name for not knowing makes
// the gap visible instead of hiding it behind the feature's own name.
const UNATTRIBUTED_SURFACE = 'photo_to_deck_unattributed';

interface RawPhotoBody {
  imageBase64?: unknown;
  mediaType?: unknown;
  deckName?: unknown;
  width?: unknown;
  height?: unknown;
  includeSourceImage?: unknown;
  density?: unknown;
  mode?: unknown;
  cardStyle?: unknown;
  mcqEnabled?: unknown;
  source?: unknown;
  clarify?: unknown;
  choice?: unknown;
  instruction?: unknown;
  language?: unknown;
}

const CLARIFY_ON: readonly unknown[] = [1, '1', true];
const CLARIFY_OFF: readonly unknown[] = [0, '0', false];
const LANGUAGE_PATTERN = /^[a-z]{2}(-[A-Z]{2})?$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

class PhotoRequestError extends Error {}

function parseClarify(value: unknown): boolean {
  if (value == null || CLARIFY_OFF.includes(value)) return false;
  if (CLARIFY_ON.includes(value)) return true;
  throw new PhotoRequestError('clarify must be 1 when it is sent.');
}

function parseChoices(value: unknown): PhotoOptionId[] {
  if (value == null) return [];
  if (typeof value !== 'string') {
    throw new PhotoRequestError('choice must be a comma-separated string.');
  }
  const choices: PhotoOptionId[] = [];
  for (const part of value.split(',')) {
    const id = part.trim();
    if (!isPhotoOptionId(id)) {
      throw new PhotoRequestError(
        `choice must be one or more of ${PHOTO_OPTION_IDS.join(', ')}.`
      );
    }
    if (!choices.includes(id)) choices.push(id);
  }
  return choices;
}

function parseInstruction(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') {
    throw new PhotoRequestError('instruction must be text.');
  }
  const instruction = value.replace(CONTROL_CHARACTERS, '').trim();
  if (Array.from(instruction).length > PHOTO_INSTRUCTION_MAX_CHARS) {
    throw new PhotoRequestError(
      `instruction must be at most ${PHOTO_INSTRUCTION_MAX_CHARS} characters.`
    );
  }
  return instruction.length > 0 ? instruction : null;
}

function parseDirection(body: RawPhotoBody): PhotoDirection | undefined {
  const choices = parseChoices(body.choice);
  const instruction = parseInstruction(body.instruction);
  if (choices.length === 0 && instruction == null) return undefined;
  return { choices, instruction };
}

function parseLanguage(value: unknown): string | undefined {
  return typeof value === 'string' && LANGUAGE_PATTERN.test(value)
    ? value
    : undefined;
}

function isAllowedMediaType(value: unknown): value is VisionMediaType {
  return (
    typeof value === 'string' &&
    (ALLOWED_MEDIA_TYPES as string[]).includes(value)
  );
}

function parseDensity(value: unknown): PhotoDensity {
  return typeof value === 'string' &&
    (ALLOWED_DENSITIES as string[]).includes(value)
    ? (value as PhotoDensity)
    : DEFAULT_PHOTO_DENSITY;
}

function parseMode(value: unknown): PhotoMode {
  return typeof value === 'string' &&
    (ALLOWED_MODES as string[]).includes(value)
    ? (value as PhotoMode)
    : DEFAULT_PHOTO_MODE;
}

function parseCardStyle(value: unknown): PhotoCardStyle {
  return typeof value === 'string' &&
    (ALLOWED_CARD_STYLES as string[]).includes(value)
    ? (value as PhotoCardStyle)
    : DEFAULT_PHOTO_CARD_STYLE;
}

function parseClientSurface(value: unknown): string {
  if (typeof value !== 'string') {
    return UNATTRIBUTED_SURFACE;
  }
  return PHOTO_CLIENT_SURFACE.get(value) ?? UNATTRIBUTED_SURFACE;
}

// Claude's own 403 and 429 must not reach the client as 403 and 429: the web
// page reads those as "sign in" and "free photos used up", and the native app
// reads 403 as "upgrade". 503 is a status none of our own refusals use, and
// every client already treats it as "try again".
const UPSTREAM_AI_STATUSES_TO_REMAP = new Set([403, 429]);
const AI_UNAVAILABLE_CODE = 'ai_unavailable';
const AI_UNAVAILABLE_MESSAGE =
  "Couldn't reach the AI that reads your photo. Try again in a few minutes.";

function isUpstreamAiOutage(error: Error & { status?: number }): boolean {
  return (
    isClaudeApiError(error) &&
    error.status != null &&
    UPSTREAM_AI_STATUSES_TO_REMAP.has(error.status)
  );
}

function refusalMessage(error: Error & { status?: number }): string {
  const message = clientSafeMessage(error);
  if (message !== error.message) {
    console.error(
      `[photo-to-deck] provider error hidden from client status=${String(error.status)}: ${sanitizeForLog(error.message)}`
    );
  }
  return message;
}

export class PhotoToFlashcardsController {
  constructor(private readonly useCase: PhotoToFlashcardsUseCase) {}

  async create(req: express.Request, res: express.Response): Promise<void> {
    const body = req.body as RawPhotoBody;

    let clarify: boolean;
    let direction: PhotoDirection | undefined;
    try {
      clarify = parseClarify(body.clarify);
      direction = parseDirection(body);
    } catch (err) {
      if (err instanceof PhotoRequestError) {
        res.status(400).json({ message: err.message });
        return;
      }
      throw err;
    }

    const imageBase64 =
      typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    if (imageBase64.length === 0) {
      res.status(400).json({ message: 'imageBase64 is required' });
      return;
    }

    // Trust the bytes, not the client-declared type: a JPEG uploaded as
    // image/png makes Anthropic reject the message with a media_type mismatch.
    const detectedMediaType = detectFileMime(
      Buffer.from(imageBase64.slice(0, 64), 'base64')
    );
    const mediaType = isAllowedMediaType(detectedMediaType)
      ? detectedMediaType
      : body.mediaType;
    if (!isAllowedMediaType(mediaType)) {
      res.status(400).json({
        message: `Unsupported image type. Use ${ALLOWED_MEDIA_TYPES.join(', ')}.`,
      });
      return;
    }
    const deckName =
      typeof body.deckName === 'string' && body.deckName.trim()
        ? body.deckName.trim()
        : 'Photo deck';

    const width = typeof body.width === 'number' ? body.width : 512;
    const height = typeof body.height === 'number' ? body.height : 512;

    const owner = (res.locals['owner'] ?? '') as string;
    const paying = isPaying(res.locals);
    const includeSourceImage =
      typeof body.includeSourceImage === 'boolean'
        ? body.includeSourceImage
        : true;

    const mode = direction == null ? parseMode(body.mode) : 'generative';
    const cardStyle = parseCardStyle(body.cardStyle);
    const mcqEnabled = body.mcqEnabled === true;

    const input: PhotoToFlashcardsInput = {
      imageBase64,
      mediaType,
      deckName,
      owner,
      consentedProvider: consentedChatProviderOf(res.locals),
      isPaying: paying,
      imageDimensions: { width, height },
      includeSourceImage,
      density: parseDensity(body.density),
      mode,
      cardStyle,
      mcqEnabled,
      usageSurface: parseClientSurface(body.source),
      direction,
      language: parseLanguage(body.language),
    };

    let result: Awaited<ReturnType<PhotoToFlashcardsUseCase['execute']>>;
    try {
      if (clarify && direction == null) {
        const outcome = await this.useCase.executeOrOfferChoices(input);
        if (outcome.kind === 'needs_choice') {
          res.status(200).json(outcome.choices);
          return;
        }
        result = outcome.result;
      } else {
        result = await this.useCase.execute(input);
      }
    } catch (err) {
      const e = err as Error & {
        status?: number;
        used?: number;
        limit?: number;
        code?: string;
      };
      if (isUpstreamAiOutage(e)) {
        console.error(
          `[photo-to-deck] ai unavailable upstream_status=${String(e.status)}: ${sanitizeForLog(e.message)}`
        );
        res
          .status(503)
          .json({ message: AI_UNAVAILABLE_MESSAGE, code: AI_UNAVAILABLE_CODE });
        return;
      }
      if (e.status === 403) {
        res.status(403).json({ message: refusalMessage(e) });
        return;
      }
      if (e.status === 413) {
        res.status(413).json({ message: refusalMessage(e) });
        return;
      }
      if (e.status === 422) {
        res.status(422).json({ message: refusalMessage(e), code: e.code });
        return;
      }
      if (e.status === 429) {
        res.status(429).json({
          message: refusalMessage(e),
          code: e.code,
          used: e.used,
          limit: e.limit,
        });
        return;
      }
      throw err;
    }

    res.setHeader(
      'Content-Disposition',
      buildContentDisposition(path.basename(result.apkgPath))
    );
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Card-Count', String(result.cardCount));
    res.setHeader('X-MCQ-Count', String(result.mcqCount));
    res.setHeader('X-MCQ-Skipped-Count', String(result.mcqSkippedCount));

    const stream = fs.createReadStream(result.apkgPath);
    stream.on('end', () => fs.unlink(result.apkgPath, () => undefined));
    stream.pipe(res);
  }
}

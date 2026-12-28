import {
  isCSVFile,
  isHTMLFile,
  isMarkdownFile,
  isPDFFile,
  isPlainText,
} from '../storage/checks';
import type { PdfExtractionResult } from '../parser/extractPdfText';
import { AI_PREVIEW_MAX_INPUT_CHARS } from '../claude/aiPreview';
import { readableTextBytes } from '../rtf/readableUpload';
import {
  isHtmlFitToReadInProcess,
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
} from '../parser/htmlTooLargeToParse';
import { readHtmlOffThread } from '../htmlRead/readHtmlOffThread';
import { isConversionQueueRefusedError } from '../workerTermination';

// Only the first pages feed the preview, so a lecture deck or a whole textbook
// costs the same bounded call as a one-pager.
export const AI_PREVIEW_MAX_PAGES = 5;

// The file types the preview can read text out of without the full parser
// pipeline. Everything else (slides, zips, images, docx) falls through to
// today's behaviour instead of a preview.
export function isAiPreviewExtractable(filename: string): boolean {
  return Boolean(
    isPDFFile(filename) ||
    isHTMLFile(filename) ||
    isMarkdownFile(filename) ||
    isPlainText(filename) ||
    isCSVFile(filename)
  );
}

export interface PreviewTextDeps {
  extractPdf?: (buffer: Buffer) => Promise<PdfExtractionResult>;
}

async function extractPdfPreview(
  bytes: Buffer,
  deps: PreviewTextDeps
): Promise<string | null> {
  const result =
    deps.extractPdf != null
      ? await deps.extractPdf(bytes)
      : await (
          await import('../parser/extractPdfText')
        ).extractPdfText(bytes, {
          maxPages: AI_PREVIEW_MAX_PAGES,
        });
  if (result.isDrmLocked || result.needsCredential) {
    return null;
  }
  return result.pages
    .slice(0, AI_PREVIEW_MAX_PAGES)
    .map((page) => page.text)
    .join('\n\n');
}

async function extractHtmlText(
  filename: string,
  bytes: Buffer,
  owner: string
): Promise<string | null> {
  const html = readableTextBytes(filename, bytes).toString('utf-8');
  if (!isHtmlFitToReadInProcess(html)) return null;
  try {
    return await readHtmlOffThread('previewText', html, owner);
  } catch (error) {
    if (
      !isHtmlNestedTooDeeplyError(error) &&
      !isHtmlTooLargeToParseError(error) &&
      !isConversionQueueRefusedError(error)
    ) {
      console.warn('[aiPreview] html read failed, no preview', {
        reason: error instanceof Error ? error.name : typeof error,
      });
    }
    return null;
  }
}

async function extractRaw(
  filename: string,
  bytes: Buffer,
  owner: string,
  deps: PreviewTextDeps
): Promise<string | null> {
  if (isPDFFile(filename)) {
    return extractPdfPreview(bytes, deps);
  }
  if (isHTMLFile(filename)) {
    return extractHtmlText(filename, bytes, owner);
  }
  if (
    isMarkdownFile(filename) ||
    isPlainText(filename) ||
    isCSVFile(filename)
  ) {
    return readableTextBytes(filename, bytes).toString('utf-8');
  }
  return null;
}

// Pulls a bounded text sample out of an uploaded file for the AI preview. The
// result is trimmed and hard-capped at AI_PREVIEW_MAX_INPUT_CHARS so the preview
// call's input is bounded before it ever reaches the model. Returns null when
// there is nothing readable (unsupported type, empty, DRM-locked PDF, HTML the
// conversion would refuse, or a reader too busy to take it).
export async function extractPreviewText(
  filename: string,
  bytes: Buffer,
  owner: string,
  deps: PreviewTextDeps = {}
): Promise<string | null> {
  const raw = await extractRaw(filename, bytes, owner, deps);
  if (raw == null) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, AI_PREVIEW_MAX_INPUT_CHARS);
}

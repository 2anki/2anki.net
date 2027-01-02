import type { UploadErrorCode } from '@server/types/UploadErrorBody';

export type {
  UploadErrorBody,
  UploadErrorCode,
} from '@server/types/UploadErrorBody';

export const UPLOAD_ERROR_CODES = [
  'unsupported_format',
  'too_large',
  'too_many_files',
  'invalid_markup',
  'malformed_notion',
  'corrupted_apkg',
  'password_protected_pdf',
  'pdf_processing_failed',
  'pdf_page_limit',
  'setting_too_long',
  'docx_processing_failed',
  'claude_parse_failed',
  'empty_export',
  'image_only_no_text',
  'markdown_likely_lossy',
  'parser_crash',
  'worker_timeout',
  'notion_rate_limit',
  'notion_object_not_found',
  'notion_unauthorized',
  'notion_unavailable',
  'apkg_too_large_for_anki',
  'zip_invalid',
  'zip_damaged',
  'zip_incomplete',
  'zip_too_large',
  'ai_credits_exhausted',
  'owner_changed',
  'deck_builder_crash',
  'claude_refusal',
  'not_a_powerpoint',
  'ai_provider_unavailable',
  'ai_provider_changed',
  'nested_too_deeply',
  'no_cards_generated',
  'disposable_email',
  'unknown',
] as const satisfies readonly UploadErrorCode[];

export function isUploadErrorCode(value: unknown): value is UploadErrorCode {
  return (
    typeof value === 'string' &&
    (UPLOAD_ERROR_CODES as readonly string[]).includes(value)
  );
}

import { stripHtmlTags } from '../../../lib/text/stripHtmlTags';
import { readTooLongSetting } from './readUploadErrorDetails';
import {
  isUploadErrorCode,
  type UploadErrorBody,
  type UploadErrorCode,
} from '../../../types/UploadErrorBody';
import { isEmptyUploadReading } from '../../../lib/upload/isEmptyUploadReading';
import { readRescueCandidates } from '../../../lib/upload/isRescueCandidate';

const REJECTED_FALLBACK =
  'The server rejected the upload. Try again or email support@2anki.net.';

const isValidCode = isUploadErrorCode;

const isFileCap = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

export async function extractErrorMessage(
  response: Response
): Promise<UploadErrorBody> {
  try {
    const body = await response.clone().json();
    if (typeof body?.message === 'string' && body.message.trim().length > 0) {
      const code: UploadErrorCode = isValidCode(body.code)
        ? body.code
        : 'unknown';
      const result: UploadErrorBody = { code, message: body.message };
      if (typeof body.empty_reason === 'string') {
        result.empty_reason = body.empty_reason;
      }
      if (isEmptyUploadReading(body.reading)) {
        result.reading = body.reading;
      }
      const rescue = readRescueCandidates(body.rescue);
      if (rescue.length > 0) {
        result.rescue = rescue;
      }
      if (typeof body.signed_in === 'boolean') {
        result.signed_in = body.signed_in;
      }
      const setting = readTooLongSetting(body.setting);
      if (code === 'setting_too_long' && setting != null) {
        result.setting = setting;
      }
      if (code === 'too_many_files' && isFileCap(body.cap)) {
        result.cap = body.cap;
      }
      return result;
    }
  } catch {
    const text = await response.text().catch(() => '');
    const stripped = stripHtmlTags(text);
    if (stripped.length > 0 && stripped.length < 500) {
      return { code: 'unknown', message: stripped };
    }
  }
  return { code: 'unknown', message: REJECTED_FALLBACK };
}

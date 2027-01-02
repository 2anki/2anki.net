import i18n from '../../../lib/i18n';
import { stripHtmlTags } from '../../../lib/text/stripHtmlTags';
import type { UploadErrorBody } from '../../../types/UploadErrorBody';
import { formatAcceptedFormats } from '../../../pages/UploadPage/helpers/getAcceptedContentTypes';
import { SignOutFailedError } from '../../../lib/errors/SignOutFailedError';
import { SignOutEverywhereFailedError } from '../../../lib/errors/SignOutEverywhereFailedError';
import { ownValue } from '../../../lib/misc/ownValue';

export type ErrorHandlerType = (error: unknown) => void;

interface FriendlyError {
  title: string;
  detail?: string;
  actionLink?: { text: string; to: string };
}

function tr(
  key: string,
  fallback: string,
  values?: Record<string, unknown>
): string {
  return i18n.t(`errors:${key}`, { defaultValue: fallback, ...values });
}

const FALLBACK = (): FriendlyError => ({
  title: tr('messages.fallback.title', 'Something went wrong.'),
  detail: tr(
    'messages.fallback.detail',
    'Try again. If the problem keeps happening, email support@2anki.net.'
  ),
});

const UPLOAD_FALLBACK = (): FriendlyError => ({
  title: tr(
    'messages.uploadFallback.title',
    'Something broke while reading this file.'
  ),
  detail: tr(
    'messages.uploadFallback.detail',
    'Try again, or send the file to support@2anki.net so we can fix the parser.'
  ),
});

function toText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return '';
}

const NOTION_UNAUTHORIZED = (): FriendlyError => ({
  title: tr(
    'messages.notionUnauthorized.title',
    'Your Notion connection expired'
  ),
  detail: tr(
    'messages.notionUnauthorized.detail',
    'Sign in to Notion again to keep converting your pages.'
  ),
  actionLink: {
    text: tr('messages.notionUnauthorized.action', 'Reconnect Notion'),
    to: '/notion',
  },
});

function httpMeta(error: unknown): { status?: number; url?: string } {
  if (error != null && typeof error === 'object') {
    const e = error as { status?: unknown; url?: unknown };
    return {
      status: typeof e.status === 'number' ? e.status : undefined,
      url: typeof e.url === 'string' ? e.url : undefined,
    };
  }
  return {};
}

export function isNotionUnauthorized(error: unknown): boolean {
  if (error != null && typeof error === 'object' && 'code' in error) {
    return (error as { code: unknown }).code === 'notion_unauthorized';
  }
  const raw = toText(error).toLowerCase();
  return raw.includes('api token is invalid');
}

const SIGN_OUT_FAILED = (): FriendlyError => ({
  title: tr('messages.signOutFailed.title', "Couldn't log you out."),
  detail: tr(
    'messages.signOutFailed.detail',
    "You're still signed in on this device. Try again in a moment."
  ),
});

const SIGN_OUT_EVERYWHERE_FAILED = (): FriendlyError => ({
  title: tr(
    'messages.signOutEverywhereFailed.title',
    "Couldn't log out your other sessions."
  ),
  detail: tr(
    'messages.signOutEverywhereFailed.detail',
    'Other devices may still be signed in. Sign in again, then repeat Log out everywhere.'
  ),
});

const NOTION_CODES_WITH_CLIENT_COPY = new Set<string>([
  'notion_unavailable',
  'notion_rate_limit',
  'notion_object_not_found',
]);

function notionCodeCopy(error: unknown): FriendlyError | undefined {
  if (error == null || typeof error !== 'object' || !('code' in error)) {
    return undefined;
  }
  const { code } = error as { code: unknown };
  if (typeof code !== 'string' || !NOTION_CODES_WITH_CLIENT_COPY.has(code)) {
    return undefined;
  }
  const uploadCode = code as UploadErrorBody['code'];
  const defaults = uploadCodeDefaults(uploadCode);
  return defaults && localizeUploadCode(uploadCode, defaults);
}

function isFailedNotionRequest(status?: number, url?: string): boolean {
  return (
    status != null &&
    status >= 400 &&
    status !== 401 &&
    status !== 404 &&
    url?.startsWith('/api/notion/') === true
  );
}

const NOTION_REQUEST_FAILED = (): FriendlyError => ({
  title: tr(
    'messages.notionRequestFailed.title',
    "We couldn't load this from Notion."
  ),
  detail: tr(
    'messages.notionRequestFailed.detail',
    'Try again in a minute. If it keeps happening, check that the page is shared with the 2anki integration in Notion, or email support@2anki.net.'
  ),
});

const NOTION_CONNECTION_LOOKUP_URL = '/api/notion/get-notion-link';

const NOTION_CONNECTION_LOOKUP_FAILED = (): FriendlyError => ({
  title: tr(
    'messages.notionConnectionLookupFailed.title',
    "We couldn't check your Notion connection."
  ),
  detail: tr(
    'messages.notionConnectionLookupFailed.detail',
    'Try again in a minute. If it keeps happening, email support@2anki.net.'
  ),
});

export function classifyError(error: unknown): FriendlyError {
  if (isNotionUnauthorized(error)) return NOTION_UNAUTHORIZED();
  if (error instanceof SignOutFailedError) return SIGN_OUT_FAILED();
  if (error instanceof SignOutEverywhereFailedError)
    return SIGN_OUT_EVERYWHERE_FAILED();

  const notionCopy = notionCodeCopy(error);
  if (notionCopy) return notionCopy;
  const { status, url } = httpMeta(error);
  if (isFailedNotionRequest(status, url)) {
    return url === NOTION_CONNECTION_LOOKUP_URL
      ? NOTION_CONNECTION_LOOKUP_FAILED()
      : NOTION_REQUEST_FAILED();
  }

  const raw = toText(error);

  if (!raw) return FALLBACK();

  const lower = raw.toLowerCase();

  if (
    error instanceof TypeError ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed')
  ) {
    return {
      title: tr('messages.network.title', "Couldn't reach 2anki."),
      detail: tr(
        'messages.network.detail',
        'Check your connection and try again.'
      ),
    };
  }

  if (
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('econnrefused') ||
    lower.includes('gateway_timeout') ||
    lower.includes('service_unavailable')
  ) {
    return {
      title: tr(
        'messages.serviceUnavailable.title',
        'The service is unreachable right now.'
      ),
      detail: tr(
        'messages.serviceUnavailable.detail',
        'This is usually temporary. Try again in a moment.'
      ),
    };
  }

  if (lower.includes('rate_limited') || lower.includes('429')) {
    return {
      title: tr('messages.rateLimited.title', 'Too many requests.'),
      detail: tr('messages.rateLimited.detail', 'Try again in a minute.'),
    };
  }

  if (
    lower.includes('unauthorized') ||
    lower.includes('401') ||
    lower.includes('authentication required')
  ) {
    return {
      title: tr('messages.sessionExpired.title', 'Session expired.'),
      detail: tr(
        'messages.sessionExpired.detail',
        'Sign in again to continue.'
      ),
      actionLink: {
        text: tr('messages.sessionExpired.action', 'Sign in'),
        to: '/login',
      },
    };
  }

  if (
    (status === 404 || lower.includes('404')) &&
    url?.startsWith('/api/apkg/')
  ) {
    return {
      title: tr('messages.apkgGone.title', 'This deck is no longer available.'),
      detail: tr(
        'messages.apkgGone.detail',
        'Uploaded decks are removed after a while. Convert or upload it again to preview it.'
      ),
      actionLink: {
        text: tr('messages.apkgGone.action', 'Back to My decks'),
        to: '/downloads',
      },
    };
  }

  if (status === 413 && url?.startsWith('/api/apkg/')) {
    return {
      title: tr(
        'messages.apkgTooLargeToPreview.title',
        'This deck is too large to preview.'
      ),
      detail: tr(
        'messages.apkgTooLargeToPreview.detail',
        'Download it and open it in Anki to see its cards.'
      ),
      actionLink: {
        text: tr('messages.apkgTooLargeToPreview.action', 'Back to My decks'),
        to: '/downloads',
      },
    };
  }

  if (status === 400 && url?.startsWith('/api/apkg/')) {
    return {
      title: tr(
        'messages.apkgUnreadable.title',
        "Couldn't read this .apkg file."
      ),
      detail: tr(
        'messages.apkgUnreadable.detail',
        'Export it again from Anki, then upload the new file.'
      ),
      actionLink: {
        text: tr('messages.apkgUnreadable.action', 'Back to My decks'),
        to: '/downloads',
      },
    };
  }

  if (lower.includes('object_not_found') || lower.includes('404')) {
    return {
      title: tr(
        'messages.notionPageNotFound.title',
        "We couldn't open that Notion page."
      ),
      detail: tr(
        'messages.notionPageNotFound.detail',
        "It may have been deleted, or it's no longer shared with 2anki. Share it again in Notion, or pick a different page."
      ),
      actionLink: {
        text: tr('messages.notionPageNotFound.action', 'Choose a page'),
        to: '/notion',
      },
    };
  }

  if (lower.includes('upload_limit') || lower.includes('upload limit')) {
    return {
      title: tr(
        'messages.monthlyLimit.title',
        "You've reached your monthly limit."
      ),
      detail: tr(
        'messages.monthlyLimit.detail',
        'Upgrade your plan to convert more decks this month.'
      ),
    };
  }

  const stripped = stripHtmlTags(raw);
  if (stripped.length > 0 && stripped.length < 280) {
    return { title: stripped };
  }

  return FALLBACK();
}

export const getErrorMessage = (error: unknown): string => {
  const friendly = classifyError(error);
  return friendly.detail
    ? `${friendly.title} ${friendly.detail}`
    : friendly.title;
};

const UPLOAD_CODE_DEFAULTS: Partial<
  Record<UploadErrorBody['code'], FriendlyError>
> = {
  unsupported_format: {
    title: "This file type isn't supported.",
    detail: 'Use {{formats}}.',
  },
  too_large: {
    title: 'This file is too large to convert in one go.',
    detail: 'Split it into smaller files and convert each one separately.',
  },
  too_many_files: {
    title: "That's more files than one upload takes.",
    detail:
      'Put them in one ZIP and upload that, or send them in smaller batches.',
  },
  password_protected_pdf: {
    title: 'This PDF is password-protected.',
    detail:
      'Remove the password in your PDF reader, save a copy, and upload that.',
  },
  pdf_page_limit: {
    title: 'This file has more than 100 pages, over the limit without a plan.',
    detail:
      'Split it into parts of 100 pages or fewer and convert each one, or choose a plan to convert it in one go.',
  },
  invalid_markup: {
    title: "Part of this file has formatting we couldn't read.",
    detail:
      'Open the source, remove or simplify the block that broke, and try again.',
  },
  malformed_notion: {
    title: "This Notion database uses a view we don't support yet.",
    detail:
      'Convert the parent page, or switch the database to a different view and try again.',
  },
  corrupted_apkg: {
    title: 'This .apkg file is damaged.',
    detail: 'Re-export it from Anki, or send it to support@2anki.net.',
  },
  empty_export: {
    title: 'This export has no content we can turn into cards.',
    detail: 'Check the page has text or toggle blocks, then export again.',
  },
  markdown_likely_lossy: {
    title:
      'Notion Markdown exports flatten toggles. Re-export this page as HTML and the toggles become flashcards.',
  },
  claude_parse_failed: {
    title: 'Something went wrong while making your cards.',
    detail: 'Try again. If it keeps happening, email support@2anki.net.',
  },
  parser_crash: {
    title: "Couldn't read this file.",
    detail:
      "It may be malformed or use a structure we don't recognise yet. Try re-exporting from the source app, or send the file to support@2anki.net.",
  },
  worker_timeout: {
    title: 'This conversion took longer than the time budget.',
    detail:
      'Try splitting the file into smaller pieces, or remove very large embedded images.',
  },
  pdf_processing_failed: {
    title: "We couldn't read this PDF.",
    detail:
      'It may be damaged, password-protected, or an unsupported variant. Export the PDF again or split it into smaller files.',
  },
  docx_processing_failed: {
    title: "We couldn't read this .docx.",
    detail:
      'It may have been renamed from another format. Export it again from Word or Google Docs.',
  },
  notion_rate_limit: {
    title: 'Notion is rate-limiting us right now.',
    detail: 'Wait a minute and try again.',
  },
  notion_unavailable: {
    title: 'Notion is having trouble right now.',
    detail: 'Try again in a minute.',
  },
  notion_object_not_found: {
    title: "We couldn't open that Notion page.",
    detail: 'Share it with the 2anki integration in Notion, then try again.',
  },
  apkg_too_large_for_anki: {
    title: "This deck is over Anki's upload limit.",
    detail:
      'Split it by toggling fewer pages, or upload directly to Anki desktop.',
  },
  zip_invalid: {
    title: "Couldn't read this zip.",
    detail:
      "Make sure it's the Markdown & CSV export from Notion, not the HTML export.",
  },
  zip_incomplete: {
    title: 'This zip is incomplete.',
    detail:
      'It may still have been downloading or syncing. Wait until that finishes, then upload it again.',
  },
  zip_too_large: {
    title: 'This upload is too large to process.',
    detail: 'Split it into smaller uploads and try again.',
  },
  zip_damaged: {
    title: 'Part of this zip is damaged.',
    detail: 'Download or zip the files again, then upload the new zip.',
  },
  deck_builder_crash: {
    title: 'Something broke on our end building this deck.',
    detail: 'Try again. If it keeps failing, email support@2anki.net.',
  },
  claude_refusal: {
    title: 'The AI declined to make cards from this file.',
    detail:
      'If you added user instructions for PDF conversion, remove them under PDF & AI in Settings and try again. If it keeps happening, email support@2anki.net.',
  },
  nested_too_deeply: {
    title: 'This file has too many blocks nested inside each other to convert.',
    detail:
      'Move the most deeply nested blocks to the top level, then upload the file again.',
  },
  not_a_powerpoint: {
    title: "This file isn't a PowerPoint presentation.",
    detail:
      'Export it as .pptx from PowerPoint, Keynote, or Google Slides, then upload it again.',
  },
  ai_provider_changed: {
    title: "You changed AI provider, so this file wasn't converted.",
    detail: 'Upload it again.',
  },
  ai_provider_unavailable: {
    title: "The AI provider you picked isn't available right now.",
    detail: 'No credits were used. Pick another one on your account page.',
  },
  ai_credits_exhausted: {
    title: "You're out of AI credits.",
    detail:
      'AI credits come back when your allowance resets. Turn off AI cards to convert now with the standard parser.',
  },
  no_cards_generated: {
    title: 'Read the photo, but found nothing in it to turn into cards.',
    detail: 'Try a photo with more to study.',
  },
};

function uploadCodeDefaults(
  code: UploadErrorBody['code']
): FriendlyError | undefined {
  return ownValue<FriendlyError | undefined>(UPLOAD_CODE_DEFAULTS, code);
}

function localizeUploadCode(
  code: UploadErrorBody['code'],
  defaults: FriendlyError
): FriendlyError {
  const localized: FriendlyError = {
    title: tr(`upload.${code}.title`, defaults.title),
  };
  if (defaults.detail !== undefined) {
    const values =
      code === 'unsupported_format'
        ? { formats: formatAcceptedFormats(i18n.language) }
        : undefined;
    localized.detail = tr(`upload.${code}.detail`, defaults.detail, values);
  }
  return localized;
}

const NOTION_TOO_LARGE_TITLE = 'This export is too large to convert in one go.';
const NOTION_TOO_LARGE_DETAIL =
  'Split it into smaller Notion subpages and convert each one separately.';

// A Notion page job that ran out of room splits into subpages, not files.
export function classifyNotionTooLarge(): FriendlyError {
  return {
    title: tr('upload.too_large_notion.title', NOTION_TOO_LARGE_TITLE),
    detail: tr('upload.too_large_notion.detail', NOTION_TOO_LARGE_DETAIL),
  };
}

// A Map so a setting off the wire can never reach an Object.prototype key.
const SETTING_TOO_LONG = new Map<string, FriendlyError>(
  Object.entries({
    user_instructions: {
      title: 'Your user instructions for PDF conversion are too long.',
      detail: 'Shorten them under PDF & AI in Settings, then upload again.',
    },
    deck_name: {
      title: 'Your saved deck name is too long.',
      detail: 'Shorten it under Deck name in Settings, then upload again.',
    },
    other: {
      title:
        'A setting saved in this browser is too long to send with your upload.',
      detail: 'Open Settings, choose Reset to defaults, and upload again.',
    },
  })
);

function classifySettingTooLong(
  setting: UploadErrorBody['setting']
): FriendlyError {
  const key =
    setting != null && SETTING_TOO_LONG.has(setting) ? setting : 'other';
  const defaults = SETTING_TOO_LONG.get(key) as FriendlyError;
  return {
    title: tr(`upload.setting_too_long.${key}.title`, defaults.title),
    detail: tr(`upload.setting_too_long.${key}.detail`, defaults.detail ?? ''),
  };
}

function classifyTooManyFiles(cap: number): FriendlyError {
  const defaults = UPLOAD_CODE_DEFAULTS.too_many_files as FriendlyError;
  return {
    title: tr(
      'upload.too_many_files.titleWithCap',
      "That's more than {{cap}} files for one upload.",
      { cap }
    ),
    detail: tr('upload.too_many_files.detail', defaults.detail ?? ''),
  };
}

export function classifyUploadError(body: UploadErrorBody): FriendlyError {
  if (body.code === 'setting_too_long') {
    return classifySettingTooLong(body.setting);
  }
  if (body.code === 'too_many_files' && body.cap != null) {
    return classifyTooManyFiles(body.cap);
  }
  const defaults = uploadCodeDefaults(body.code);
  if (defaults) return localizeUploadCode(body.code, defaults);
  const stripped = stripHtmlTags(body.message);
  if (stripped.length > 0 && stripped.length < 280) {
    return { title: stripped };
  }
  return UPLOAD_FALLBACK();
}

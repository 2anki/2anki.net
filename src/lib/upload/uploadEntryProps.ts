const UPLOAD_PAGES = [
  'home',
  'upload',
  'landing',
  'answers',
  'deck_tool',
  'docs',
] as const;
const FILE_INPUTS = ['drag', 'choose', 'handoff'] as const;

export type UploadPage = (typeof UPLOAD_PAGES)[number];
export type FileInput = (typeof FILE_INPUTS)[number];

export const UPLOAD_PAGE_FIELD = 'upload_page';
export const FILE_INPUT_FIELD = 'file_input';

export type UploadEntryProps = {
  upload_page?: UploadPage;
  file_input?: FileInput;
};

function isOneOf<T extends string>(
  value: unknown,
  allowed: readonly T[]
): value is T {
  return typeof value === 'string' && allowed.some((item) => item === value);
}

export function uploadEntryProps(body: unknown): UploadEntryProps {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) {
    return {};
  }
  const fields = body as Record<string, unknown>;
  const page = fields[UPLOAD_PAGE_FIELD];
  const input = fields[FILE_INPUT_FIELD];
  return {
    ...(isOneOf(page, UPLOAD_PAGES) ? { upload_page: page } : {}),
    ...(isOneOf(input, FILE_INPUTS) ? { file_input: input } : {}),
  };
}

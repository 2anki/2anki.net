import type {
  FileInput,
  UploadPage,
} from '@server/lib/upload/uploadEntryProps';

export type { FileInput, UploadPage };

export const UPLOAD_PAGE_FIELD = 'upload_page';
export const FILE_INPUT_FIELD = 'file_input';

const UPLOAD_PAGES: readonly UploadPage[] = [
  'home',
  'upload',
  'landing',
  'answers',
  'deck_tool',
  'docs',
];

export function isUploadPage(value: unknown): value is UploadPage {
  return UPLOAD_PAGES.some((page) => page === value);
}

export function uploadPageOf(pathname: string): UploadPage {
  const path = pathname.replace(/\/+$/, '');
  if (path === '') return 'home';
  if (path === '/upload') return 'upload';
  if (path.startsWith('/answers/')) return 'answers';
  if (path.startsWith('/documentation/')) return 'docs';
  return 'landing';
}

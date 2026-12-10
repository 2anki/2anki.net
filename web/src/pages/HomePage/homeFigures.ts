import {
  UPLOAD_FILE_FREE_MAX_BYTES,
  UPLOAD_FILE_PAYING_MAX_BYTES,
  megabytesLabel,
} from '../../lib/upload/uploadSizeLimits';

const GIGABYTE = 1024 * 1024 * 1024;

export const FREE_UPLOAD_LABEL = megabytesLabel(UPLOAD_FILE_FREE_MAX_BYTES);

export const PAID_UPLOAD_LABEL = `${Math.round(
  UPLOAD_FILE_PAYING_MAX_BYTES / GIGABYTE
)} GB`;

export const FORMAT_GROUPS = [
  {
    id: 'documents',
    extensions: [
      '.pdf',
      '.docx',
      '.doc',
      '.rtf',
      '.txt',
      '.md',
      '.html',
      '.epub',
    ],
  },
  { id: 'slides', extensions: ['.pptx', '.ppt'] },
  { id: 'spreadsheets', extensions: ['.xlsx', '.csv', '.tsv'] },
  { id: 'outlines', extensions: ['.opml'] },
] as const;

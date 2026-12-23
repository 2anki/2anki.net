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

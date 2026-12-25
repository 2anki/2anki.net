import express from 'express';
import axios, { AxiosError } from 'axios';

import { isPaying } from '../../../lib/isPaying';
import { getUploadLimits } from '../../../lib/misc/getUploadLimits';
import { REQUEST_TIMEOUT_MS } from '../../../lib/httpServerTimeouts';
import { handleUploadLimitError } from './handleUploadLimitError';
import { getDatabase } from '../../../data_layer';
import { getOwner } from '../../../lib/User/getOwner';
import {
  GoogleDriveFile,
  GoogleDriveRepository,
} from '../../../data_layer/GoogleDriveRepository';
import { isEmptyUpload } from './isEmptyUpload';
import { getFilesOrEmpty } from './getFilesOrEmpty';
import { isBoundedText, isPickedByteCount } from './pickShape';
import { isRecord } from '../../../lib/misc/isRecord';
import { ownValue } from '../../../lib/misc/ownValue';
import {
  createGoogleDriveDownloadLink,
  createGoogleDriveExportLink,
  NATIVE_GOOGLE_APPS_EXPORT_MIMES,
} from './createGoogleDriveDownloadLink';
import instrumentedAxios from '../../../services/observability/instrumentedAxios';

import { TOO_LARGE_UPLOAD_BODY } from '../tooLargeUploadBody';

interface DownloadedDriveFile {
  originalname: string;
  size: number;
  buffer: Buffer;
}

class DriveDownloadTooLargeError extends Error {}

const DRIVE_FILE_ID = /^[A-Za-z0-9_-]+$/;
const LONGEST_DRIVE_FILE_ID = 256;
const LONGEST_DRIVE_ACCESS_TOKEN = 4096;

function isGoogleDrivePick(value: unknown): value is GoogleDriveFile {
  return (
    isRecord(value) &&
    isBoundedText(value.id, LONGEST_DRIVE_FILE_ID) &&
    DRIVE_FILE_ID.test(value.id) &&
    typeof value.name === 'string' &&
    typeof value.mimeType === 'string' &&
    (value.sizeBytes === undefined || isPickedByteCount(value.sizeBytes))
  );
}

function resolveUrlAndName(file: GoogleDriveFile): {
  url: string;
  originalname: string;
} {
  const exportSpec = ownValue(NATIVE_GOOGLE_APPS_EXPORT_MIMES, file.mimeType);
  if (exportSpec) {
    const baseName = file.name.replace(/\.[^.]+$/, '');
    return {
      url: createGoogleDriveExportLink(file, exportSpec.exportMime),
      originalname: baseName + exportSpec.extension,
    };
  }
  return {
    url: createGoogleDriveDownloadLink(file),
    originalname: file.name,
  };
}

function declaredSizeOf(file: GoogleDriveFile): number {
  const declared: unknown = file.sizeBytes;
  return typeof declared === 'number' ? declared : 0;
}

function declaredTotal(files: GoogleDriveFile[]): number {
  return files.reduce((total, file) => total + declaredSizeOf(file), 0);
}

function isOverMaxContentLength(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.code === AxiosError.ERR_BAD_RESPONSE &&
    error.message.startsWith('maxContentLength')
  );
}

function toBuffer(data: ArrayBuffer | Buffer): Buffer {
  return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

async function downloadWithinBudget(
  files: GoogleDriveFile[],
  googleDriveAuth: string,
  budgetBytes: number,
  signal: AbortSignal
): Promise<DownloadedDriveFile[]> {
  const downloaded: DownloadedDriveFile[] = [];
  let usedBytes = 0;
  for (const file of files) {
    const remainingBytes = budgetBytes - usedBytes;
    const { url, originalname } = resolveUrlAndName(file);
    let buffer: Buffer;
    try {
      const contents = await instrumentedAxios.get<ArrayBuffer | Buffer>(
        'google_drive',
        url,
        {
          headers: {
            Authorization: `Bearer ${googleDriveAuth}`,
          },
          responseType: 'arraybuffer',
          maxContentLength: remainingBytes,
          maxBodyLength: remainingBytes,
          signal,
        }
      );
      buffer = toBuffer(contents.data);
    } catch (error) {
      if (isOverMaxContentLength(error)) {
        throw new DriveDownloadTooLargeError();
      }
      throw error;
    }
    usedBytes += buffer.length;
    if (usedBytes > budgetBytes) {
      throw new DriveDownloadTooLargeError();
    }
    downloaded.push({ originalname, size: buffer.length, buffer });
  }
  return downloaded;
}

export async function handleGoogleDrive(
  req: express.Request,
  res: express.Response,
  handleUpload: (req: express.Request, res: express.Response) => void
) {
  const deadline = new AbortController();
  const deadlineTimer = setTimeout(() => deadline.abort(), REQUEST_TIMEOUT_MS);
  try {
    const files = getFilesOrEmpty(req.body, isGoogleDrivePick);
    if (isEmptyUpload(files)) {
      res.status(400).send('No Google Drive files selected, one is required.');
      return;
    }

    const googleDriveAuth: unknown = req.body.googleDriveAuth;
    if (
      !isBoundedText(googleDriveAuth, LONGEST_DRIVE_ACCESS_TOKEN) ||
      googleDriveAuth === 'undefined' ||
      googleDriveAuth === 'null'
    ) {
      res.status(400).send('Google Drive authentication is missing.');
      return;
    }

    const paying = isPaying(res.locals);
    const limits = getUploadLimits(paying);
    if (!paying && declaredTotal(files) > limits.fileSize) {
      handleUploadLimitError(req, res, new Error('File too large'));
      return;
    }
    const repo = new GoogleDriveRepository(getDatabase());
    const owner = getOwner(res);
    if (owner) {
      await repo.saveFiles(files, owner);
    }

    // @ts-ignore — Express request does not declare files in its type
    req.files = await downloadWithinBudget(
      files,
      googleDriveAuth,
      limits.fileSize,
      deadline.signal
    );
    handleUpload(req, res);
  } catch (error) {
    if (error instanceof DriveDownloadTooLargeError) {
      console.info('[handleGoogleDrive] refused a download over the size cap', {
        requestId: res.locals.requestId,
        paying: isPaying(res.locals),
      });
      res.status(413).json(TOO_LARGE_UPLOAD_BODY);
      return;
    }
    console.error('[handleGoogleDrive] failed:', error);
    res.status(400).send('Error handling Google Drive files');
  } finally {
    clearTimeout(deadlineTimer);
  }
}

import express from 'express';
import axios, { AxiosError } from 'axios';

import {
  DropboxFile,
  DropboxRepository,
} from '../../../data_layer/DropboxRepository';
import instrumentedAxios from '../../../services/observability/instrumentedAxios';
import { isPaying } from '../../../lib/isPaying';
import { getUploadLimits } from '../../../lib/misc/getUploadLimits';
import { REQUEST_TIMEOUT_MS } from '../../../lib/httpServerTimeouts';
import { handleUploadLimitError } from './handleUploadLimitError';
import { getDatabase } from '../../../data_layer';
import { getOwner } from '../../../lib/User/getOwner';
import { isEmptyUpload } from './isEmptyUpload';
import { getFilesOrEmpty } from './getFilesOrEmpty';
import { isPickedByteCount } from './pickShape';
import { isRecord } from '../../../lib/misc/isRecord';

import { TOO_LARGE_UPLOAD_BODY } from '../tooLargeUploadBody';

interface DownloadedDropboxFile {
  originalname: string;
  size: number;
  buffer: Buffer;
}

class DropboxDownloadTooLargeError extends Error {}

function isDropboxPick(value: unknown): value is DropboxFile {
  return (
    isRecord(value) &&
    typeof value.link === 'string' &&
    typeof value.name === 'string' &&
    isPickedByteCount(value.bytes)
  );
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
  files: DropboxFile[],
  budgetBytes: number,
  signal: AbortSignal
): Promise<DownloadedDropboxFile[]> {
  const downloaded: DownloadedDropboxFile[] = [];
  let usedBytes = 0;
  for (const file of files) {
    const remainingBytes = budgetBytes - usedBytes;
    let buffer: Buffer;
    try {
      const contents = await instrumentedAxios.get<ArrayBuffer | Buffer>(
        'dropbox',
        file.link,
        {
          responseType: 'arraybuffer',
          maxContentLength: remainingBytes,
          maxBodyLength: remainingBytes,
          signal,
        }
      );
      buffer = toBuffer(contents.data);
    } catch (error) {
      if (isOverMaxContentLength(error)) {
        throw new DropboxDownloadTooLargeError();
      }
      throw error;
    }
    usedBytes += buffer.length;
    if (usedBytes > budgetBytes) {
      throw new DropboxDownloadTooLargeError();
    }
    downloaded.push({ originalname: file.name, size: buffer.length, buffer });
  }
  return downloaded;
}

export async function handleDropbox(
  req: express.Request,
  res: express.Response,
  handleUpload: (req: express.Request, res: express.Response) => void
) {
  const deadline = new AbortController();
  const deadlineTimer = setTimeout(() => deadline.abort(), REQUEST_TIMEOUT_MS);
  try {
    const files = getFilesOrEmpty(req.body, isDropboxPick);
    if (isEmptyUpload(files)) {
      console.debug('No dropbox files selected.');
      res
        .status(400)
        .json({ error: 'No dropbox files selected, one is required.' });
      return;
    }

    const paying = isPaying(res.locals);
    const limits = getUploadLimits(paying);
    const totalSize = files.reduce((acc, file) => acc + file.bytes, 0);
    if (!paying && totalSize > limits.fileSize) {
      handleUploadLimitError(req, res, new Error('File too large'));
      return;
    }
    const repo = new DropboxRepository(getDatabase());
    const owner = getOwner(res);
    if (owner) {
      await repo.saveFiles(files, owner);
    } else {
      console.log('Not storing anon users dropbox files');
    }
    // @ts-ignore
    req.files = await downloadWithinBudget(
      files,
      limits.fileSize,
      deadline.signal
    );
    handleUpload(req, res);
  } catch (error) {
    if (error instanceof DropboxDownloadTooLargeError) {
      console.info('[handleDropbox] refused a download over the size cap', {
        requestId: res.locals.requestId,
        paying: isPaying(res.locals),
      });
      res.status(413).json(TOO_LARGE_UPLOAD_BODY);
      return;
    }
    console.debug('Error handling dropbox files', error);
    res.status(400).json({ error: 'Error handling dropbox files' });
  } finally {
    clearTimeout(deadlineTimer);
  }
}

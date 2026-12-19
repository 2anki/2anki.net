import axios from 'axios';

import instrumentedAxios from '../../observability/instrumentedAxios';
import type { MediaDownloadLimits } from './mediaDownloadLimits';
import { RemoteMediaDeadlineError } from './RemoteMediaDeadlineError';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

const isExpiredOrMissing = (status: number | undefined): boolean =>
  status === 403 || status === 404;

export const isRemoteFetchTimeout = (error: unknown): boolean =>
  axios.isAxiosError(error) &&
  (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT');

export async function downloadMediaOrSkip(
  url: string,
  limits: MediaDownloadLimits
): Promise<Buffer | null> {
  if (url.startsWith('data:')) {
    const commaIndex = url.indexOf(',');
    if (commaIndex < 0) return null;
    const payload = url.slice(commaIndex + 1);
    const isBase64 = url.slice(0, commaIndex).includes(';base64');
    const decoded = Buffer.from(payload, isBase64 ? 'base64' : 'utf-8');
    if (decoded.length > limits.maxBytes) {
      throw new RemoteMediaTooLargeError(limits.maxBytes);
    }
    return decoded;
  }

  const deadline = new AbortController();
  let deadlineTimer: NodeJS.Timeout | undefined;
  const deadlinePassed = new Promise<never>((_, reject) => {
    deadlineTimer = setTimeout(() => {
      deadline.abort();
      reject(new RemoteMediaDeadlineError(limits.deadlineMs));
    }, limits.deadlineMs);
  });

  try {
    const response = await Promise.race([
      instrumentedAxios.get<Buffer>('notion', url, {
        responseType: 'arraybuffer',
        maxContentLength: limits.maxBytes,
        maxBodyLength: limits.maxBytes,
        signal: deadline.signal,
        ...(limits.idleTimeoutMs == null
          ? {}
          : { timeout: limits.idleTimeoutMs }),
      }),
      deadlinePassed,
    ]);
    return response.data;
  } catch (error) {
    if (deadline.signal.aborted) {
      throw new RemoteMediaDeadlineError(limits.deadlineMs);
    }
    if (!axios.isAxiosError(error)) throw error;
    if (isExpiredOrMissing(error.response?.status)) return null;
    if (error.message.includes('maxContentLength')) {
      throw new RemoteMediaTooLargeError(limits.maxBytes);
    }
    throw error;
  } finally {
    clearTimeout(deadlineTimer);
  }
}

import axios from 'axios';

import instrumentedAxios from '../../observability/instrumentedAxios';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

const isExpiredOrMissing = (status: number | undefined): boolean =>
  status === 403 || status === 404;

export const isRemoteFetchTimeout = (error: unknown): boolean =>
  axios.isAxiosError(error) &&
  (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT');

export async function downloadMediaOrSkip(
  url: string,
  maxBytes?: number,
  idleTimeoutMs?: number
): Promise<Buffer | null> {
  if (url.startsWith('data:')) {
    const commaIndex = url.indexOf(',');
    if (commaIndex < 0) return null;
    const payload = url.slice(commaIndex + 1);
    const isBase64 = url.slice(0, commaIndex).includes(';base64');
    return Buffer.from(payload, isBase64 ? 'base64' : 'utf-8');
  }

  try {
    const response = await instrumentedAxios.get<Buffer>('notion', url, {
      responseType: 'arraybuffer',
      ...(maxBytes == null
        ? {}
        : { maxContentLength: maxBytes, maxBodyLength: maxBytes }),
      ...(idleTimeoutMs == null ? {} : { timeout: idleTimeoutMs }),
    });
    return response.data;
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    if (isExpiredOrMissing(error.response?.status)) return null;
    if (maxBytes != null && error.message.includes('maxContentLength')) {
      throw new RemoteMediaTooLargeError(maxBytes);
    }
    throw error;
  }
}

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

import ImageOcclusionRouter, { IMAGE_UPLOAD_DIR } from './ImageOcclusionRouter';

function tempFilesHolding(marker: string): string[] {
  return fs
    .readdirSync(IMAGE_UPLOAD_DIR)
    .map((name) => path.join(IMAGE_UPLOAD_DIR, name))
    .filter((entry) => {
      try {
        const stat = fs.lstatSync(entry);
        return (
          stat.isFile() &&
          stat.size === marker.length &&
          fs.readFileSync(entry, 'utf8') === marker
        );
      } catch {
        return false;
      }
    });
}

describe('POST /api/image-occlusion refused before the deck is built', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    const app = express();
    app.use(cookieParser());
    app.use(ImageOcclusionRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
  });

  it.each([
    [
      'invalid JSON in the data field',
      '{not json',
      'Invalid JSON in data field.',
    ],
    [
      'no image entries',
      JSON.stringify({ deckName: 'Anatomy', images: [] }),
      'At least one image is required.',
    ],
  ])(
    'answers 400 for %s and removes the uploaded image',
    async (_label, data, message) => {
      const marker = `occlusion-upload-${randomUUID()}`;
      const body = new FormData();
      body.append(
        'images',
        new Blob([marker], { type: 'image/png' }),
        'diagram.png'
      );
      body.append('data', data);

      const response = await fetch(`${baseUrl}/api/image-occlusion`, {
        method: 'POST',
        body,
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message });
      await vi.waitFor(() => {
        expect(tempFilesHolding(marker)).toEqual([]);
      });
    }
  );
});

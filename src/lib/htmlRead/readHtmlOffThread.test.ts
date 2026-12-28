import fs from 'node:fs';
import path from 'node:path';

import { HtmlNestedTooDeeplyError } from '../parser/htmlTooLargeToParse';
import { censusFromHtml } from '../../infrastracture/adapters/fileConversion/censusFromHtml';
import { prepareDocument } from '../claude/prepareDocument';
import { attachmentTextOf, previewTextOf } from './htmlReaders';
import {
  HTML_READ_WORKERS,
  readHtmlOffThread,
  runningHtmlReadWorkers,
} from './readHtmlOffThread';

const FIXTURE = fs.readFileSync(
  path.join(__dirname, '../../test/fixtures/Nested Toggles.html'),
  'utf8'
);
const SLOW_PAGE = '<p>x</p>'.repeat(1_000_000);
const SHORT_LIMIT_MS = 200;
const REFUSAL_SLACK_MS = 3_000;
const WORKER_TEST_TIMEOUT_MS = 30_000;

async function refusalTime(read: Promise<unknown>): Promise<number> {
  const start = Date.now();
  await expect(read).rejects.toBeInstanceOf(HtmlNestedTooDeeplyError);
  return Date.now() - start;
}

describe('readHtmlOffThread', () => {
  it(
    'reads a normal page the way the in-process reader does',
    async () => {
      await expect(readHtmlOffThread('previewText', FIXTURE)).resolves.toBe(
        previewTextOf(FIXTURE)
      );
      await expect(readHtmlOffThread('attachmentText', FIXTURE)).resolves.toBe(
        attachmentTextOf(FIXTURE)
      );
      await expect(readHtmlOffThread('census', FIXTURE)).resolves.toEqual(
        censusFromHtml(FIXTURE)
      );
      const { durationMs: _ms, ...inProcess } = prepareDocument(FIXTURE);
      await expect(
        readHtmlOffThread('claudeDocument', FIXTURE)
      ).resolves.toMatchObject(inProcess);
    },
    WORKER_TEST_TIMEOUT_MS
  );

  it(
    'refuses a page that reads past the time limit within the limit',
    async () => {
      await readHtmlOffThread('previewText', FIXTURE);
      const ms = await refusalTime(
        readHtmlOffThread('previewText', SLOW_PAGE, SHORT_LIMIT_MS)
      );
      expect(ms).toBeLessThan(SHORT_LIMIT_MS + REFUSAL_SLACK_MS);
    },
    WORKER_TEST_TIMEOUT_MS
  );

  it(
    'stops the worker thread of a read over the limit',
    async () => {
      await Promise.all(
        Array.from({ length: HTML_READ_WORKERS }, () =>
          refusalTime(
            readHtmlOffThread('previewText', SLOW_PAGE, SHORT_LIMIT_MS)
          )
        )
      );
      await vi.waitFor(() => expect(runningHtmlReadWorkers()).toBe(0), {
        timeout: 5_000,
      });
      await expect(readHtmlOffThread('previewText', FIXTURE)).resolves.toBe(
        previewTextOf(FIXTURE)
      );
      expect(runningHtmlReadWorkers()).toBeLessThanOrEqual(HTML_READ_WORKERS);
    },
    WORKER_TEST_TIMEOUT_MS
  );

  it(
    'gives each read its own time limit when reads run side by side',
    async () => {
      const reads = [
        readHtmlOffThread('previewText', SLOW_PAGE, SHORT_LIMIT_MS),
        readHtmlOffThread('previewText', SLOW_PAGE, SHORT_LIMIT_MS),
        readHtmlOffThread('census', FIXTURE, SHORT_LIMIT_MS * 10),
        readHtmlOffThread('previewText', FIXTURE),
      ];
      const [slowA, slowB, census, preview] = await Promise.allSettled(reads);
      expect(slowA).toMatchObject({ status: 'rejected' });
      expect(slowB).toMatchObject({ status: 'rejected' });
      expect(census).toEqual({
        status: 'fulfilled',
        value: censusFromHtml(FIXTURE),
      });
      expect(preview).toEqual({
        status: 'fulfilled',
        value: previewTextOf(FIXTURE),
      });
      expect(runningHtmlReadWorkers()).toBeLessThanOrEqual(HTML_READ_WORKERS);
    },
    WORKER_TEST_TIMEOUT_MS
  );
});

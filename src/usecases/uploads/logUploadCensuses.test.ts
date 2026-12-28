import { vi } from 'vitest';

import { logUploadCensuses } from './logUploadCensuses';
import { READING_MAX_FILES } from './readEmptyUpload';
import { wordDocumentWithText } from '../../test/fakes/chatWordDocuments';
import { conversionChildInProcess } from '../../test/fakes/conversionChildInProcess';
import {
  pageOverHalfTheTagWork,
  pageOverTagWork,
} from '../../test/fakes/nestedHtml';

function wordFiles(count: number, text: string) {
  return Array.from({ length: count }, (_unused, n) => ({
    originalname: `part-${n}.docx`,
    buffer: wordDocumentWithText(text),
  }));
}

describe('logUploadCensuses', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('censuses the files of a request one at a time and stops at the reading file cap', async () => {
    let running = 0;
    let mostAtOnce = 0;
    const { childTasks } = conversionChildInProcess(async () => {
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return '<p>notes</p>';
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await logUploadCensuses(
      wordFiles(READING_MAX_FILES + 2, 'notes'),
      'user:1'
    );

    expect(childTasks).toHaveBeenCalledTimes(READING_MAX_FILES);
    expect(mostAtOnce).toBe(1);
    const censusLines = info.mock.calls.filter(([line]) =>
      String(line).startsWith('  census=')
    );
    expect(censusLines).toHaveLength(READING_MAX_FILES);
  });

  it('spends one allowance across the Word documents of the request', async () => {
    const { childTasks } = conversionChildInProcess(() =>
      Promise.resolve('<p>notes</p>')
    );
    vi.spyOn(console, 'info').mockImplementation(() => {});

    await logUploadCensuses(
      wordFiles(2, 'a'.repeat(3 * 1024 * 1024)),
      'user:1'
    );

    expect(childTasks).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an HTML file', () => Buffer.from(pageOverTagWork()), 'busy.html'],
    ['a Word file', () => wordDocumentWithText('notes'), 'busy.docx'],
  ])(
    'logs no census for %s over the tag work limit, nor for the files after it',
    async (_label, bytesOf, originalname) => {
      conversionChildInProcess(() => Promise.resolve(pageOverTagWork()));
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      await logUploadCensuses(
        [
          {
            originalname: 'first.html',
            buffer: Buffer.from('<p>two words</p>'),
          },
          { originalname, buffer: bytesOf() },
          {
            originalname: 'notes.html',
            buffer: Buffer.from('<p>three more words</p>'),
          },
        ],
        'user:1'
      );

      const censusLines = info.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('  census='));
      expect(censusLines).toHaveLength(1);
      expect(censusLines[0]).toContain('"words":2');
    }
  );

  it('censuses the files of a request out of one tag work budget', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await logUploadCensuses(
      [
        {
          originalname: 'one.html',
          buffer: Buffer.from(pageOverHalfTheTagWork('one')),
        },
        {
          originalname: 'two.html',
          buffer: Buffer.from(pageOverHalfTheTagWork('two three')),
        },
      ],
      'user:1'
    );

    const censusLines = info.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.startsWith('  census='));
    expect(censusLines).toHaveLength(1);
    expect(censusLines[0]).toContain('"words":1');
  });
});

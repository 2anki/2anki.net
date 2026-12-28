import { vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { mockStreamFn } = vi.hoisted(() => ({ mockStreamFn: vi.fn() }));

vi.mock('@anthropic-ai/sdk', async () => {
  const actual =
    await vi.importActual<typeof import('@anthropic-ai/sdk')>(
      '@anthropic-ai/sdk'
    );
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { messages: { stream: mockStreamFn } };
    }),
  };
});

vi.mock('./events/track', () => ({ track: vi.fn() }));

import { runClaudeRestartFiles } from './UploadService';
import { isHtmlNestedTooDeeplyError } from '../lib/parser/htmlTooLargeToParse';
import { pageOverHalfTheTagWork } from '../test/fakes/nestedHtml';

function sentText(): string {
  return JSON.stringify(mockStreamFn.mock.calls.map((call) => call[0]));
}

function answeredWithOneCard() {
  return {
    on: vi.fn().mockReturnThis(),
    finalMessage: vi.fn().mockResolvedValue({
      content: [
        {
          type: 'text',
          text: JSON.stringify([
            {
              deck: 'Capitals',
              cards: [{ q: 'Capital of France', a: 'Paris' }],
            },
          ]),
        },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 },
    }),
  };
}

describe('a Claude restart of pages that each take over half the tag work limit', () => {
  let workspaceDir: string;

  beforeEach(() => {
    mockStreamFn.mockReset();
    mockStreamFn.mockImplementation(answeredWithOneCard);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restart-tag-work-'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  function writePages(count: number): string[] {
    return Array.from({ length: count }, (_unused, page) => {
      const file = path.join(workspaceDir, `page-${page}.html`);
      fs.writeFileSync(file, pageOverHalfTheTagWork(`Page ${page}`));
      return file;
    });
  }

  function writePagesInFileWorkspaces(count: number): string[] {
    return Array.from({ length: count }, (_unused, page) => {
      const fileWorkspace = path.join(workspaceDir, crypto.randomUUID());
      fs.mkdirSync(fileWorkspace);
      const file = path.join(fileWorkspace, `page-${page}.html`);
      fs.writeFileSync(file, pageOverHalfTheTagWork(`Page ${page}`));
      return file;
    });
  }

  const restart = (htmlFiles: string[]) =>
    runClaudeRestartFiles(
      htmlFiles,
      [],
      workspaceDir,
      new Set(),
      null,
      {},
      async () => undefined
    );

  it('reads one such page', async () => {
    const result = await restart(writePages(1));

    expect(result.deckInfoArrays).toHaveLength(1);
    expect(result.deckInfoArrays[0][0].cards).toHaveLength(1);
  }, 60_000);

  it('refuses the second page out of the budget the first spent', async () => {
    const failure = await restart(writePages(2)).catch(
      (error: unknown) => error
    );

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
    expect(sentText()).toContain('Page 0');
    expect(sentText()).not.toContain('Page 1');
  }, 60_000);

  it('spends the same budget on pages of different uploaded files, since the restart reads them all in the server process', async () => {
    const failure = await restart(writePagesInFileWorkspaces(2)).catch(
      (error: unknown) => error
    );

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
    expect(sentText()).toContain('Page 0');
    expect(sentText()).not.toContain('Page 1');
  }, 60_000);
});

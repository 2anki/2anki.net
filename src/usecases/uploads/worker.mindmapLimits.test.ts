import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import { runUploadGenerationInWorker } from './worker';
import { pinConversionTaskInput } from '../../lib/conversionTaskInput';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import type { UploadedFile } from '../../lib/storage/types';
import {
  MAX_MINDMAP_EXPORT_CHARS,
  MAX_MINDMAP_NOTES,
} from '../mindmaps/mindmapExportLimits';

function uploaded(originalname: string, buffer: Buffer): UploadedFile {
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype: 'application/octet-stream',
    size: buffer.length,
    destination: '',
    filename: `stored-${originalname}`,
    path: '',
    key: `key-${originalname}`,
    buffer,
    stream: null as never,
  };
}

function wideOutline(items: number): string {
  const children = Array.from(
    { length: items },
    (_, i) => `<outline text="Item ${i}"/>`
  ).join('');
  return `<?xml version="1.0"?><opml version="2.0"><head><title>Wide</title></head><body><outline text="Root">${children}</outline></body></opml>`;
}

describe('an uploaded mind map past the saved-map export limits', () => {
  const workspaces: Workspace[] = [];
  const cleanups: (() => Promise<void>)[] = [];

  beforeEach(() => {
    vi.stubEnv('SKIP_CREATE_DECK', 'true');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) await cleanup();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  async function convert(name: string, content: string) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const pinned = await pinConversionTaskInput({
      paying: true,
      files: [uploaded(name, Buffer.from(content))],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      workspace,
      enqueuedAt: 0,
      userId: null,
    });
    cleanups.push(pinned.cleanup);
    return runUploadGenerationInWorker(pinned.task);
  }

  it('keeps every card of an OPML outline with more items than the note limit', async () => {
    const items = MAX_MINDMAP_NOTES + 2;

    const result = await convert('Wide.opml', wideOutline(items));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.packages.map((p) => p.cardCount)).toEqual([items]);
    expect(result.warnings).toEqual([]);
  }, 30_000);

  it('says how many cards it left out of a Brainstorms map past the character limit', async () => {
    const label = 'x'.repeat(100_000);
    const links = Math.floor(MAX_MINDMAP_EXPORT_CHARS / (2 * label.length)) + 5;
    const map = JSON.stringify({
      nodes: [
        { id: 'a', label },
        { id: 'b', label },
      ],
      edges: Array.from({ length: links }, () => ({
        source: 'a',
        target: 'b',
      })),
    });

    const result = await convert('Big.brainstorms.json', map);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const kept = result.packages[0].cardCount;
    expect(kept).toBeLessThan(links);
    expect(result.warnings).toEqual([
      `${links - kept} cards left out (mind map too large)`,
    ]);
  }, 30_000);
});

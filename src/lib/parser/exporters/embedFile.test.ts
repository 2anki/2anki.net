import { vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { zipSync } from 'fflate';
import { setupTests } from '../../../test/configure-jest';
import { embedFile } from './embedFile';
import { EmbedFileSession } from './EmbedFileSession';
import CustomExporter from './CustomExporter';
import Workspace from '../WorkSpace';
import { ZipHandler } from '../../zip/zip';
import CardOption from '../Settings';
import { unlimitedZipPhotoReads } from '../../../test/fakes/zipPhotoReads';

beforeEach(() => setupTests());

const makeExporter = (firstDeckName = 'deck') =>
  ({
    firstDeckName,
    workspace: '/tmp',
    media: [],
    addMedia: vi.fn().mockReturnValue('/tmp/mock.png'),
  }) as unknown as CustomExporter;

const makeWorkspace = () =>
  ({ location: '/nonexistent-workspace-xyzzy' }) as unknown as Workspace;

describe('embedFile — filename-only fallback', () => {
  it('returns the single matching file when there is no collision', () => {
    const exporter = makeExporter();
    const file = { name: 'chapter1/image.png', contents: 'img-data' };

    const result = embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: [file],
      filePath: 'chapter1/sub/image.png',
      workspace: makeWorkspace(),
    });

    expect(result).not.toBeNull();
    expect(exporter.addMedia).toHaveBeenCalledWith(
      expect.any(String),
      'img-data'
    );
  });

  it('picks the file whose directory shares the most path segments with the request', () => {
    const exporter = makeExporter();
    const chapter1 = { name: 'chapter1/image.png', contents: 'chapter1-data' };
    const chapter2 = { name: 'chapter2/image.png', contents: 'chapter2-data' };

    embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: [chapter1, chapter2],
      // Does not suffix-match either file, so filename-only fallback is used.
      // requestDir = 'chapter2/sub' → chapter2 scores 1 shared segment, chapter1 scores 0.
      filePath: 'chapter2/sub/image.png',
      workspace: makeWorkspace(),
    });

    expect(exporter.addMedia).toHaveBeenCalledWith(
      expect.any(String),
      chapter2.contents
    );
  });

  it('falls back to first match when all colliding files score equally', () => {
    const exporter = makeExporter();
    const fileA = { name: 'a/image.png', contents: 'file-a' };
    const fileB = { name: 'b/image.png', contents: 'file-b' };

    // filePath has no directory, so requestDir is '' and both score 0.
    embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: [fileA, fileB],
      filePath: 'image.png',
      workspace: makeWorkspace(),
    });

    expect(exporter.addMedia).toHaveBeenCalledWith(
      expect.any(String),
      fileA.contents
    );
  });

  it('returns null when no file matches', () => {
    const exporter = makeExporter();
    const result = embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: [{ name: 'other/thing.png', contents: 'data' }],
      filePath: 'missing.png',
      workspace: makeWorkspace(),
    });

    expect(result).toBeNull();
  });

  it('does not append the literal "null" for extensionless files', () => {
    const exporter = makeExporter();
    const result = embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: [{ name: 'attachment', contents: 'binary-data' }],
      filePath: 'attachment',
      workspace: makeWorkspace(),
    });

    expect(result).not.toBeNull();
    expect(result).not.toMatch(/null$/);
    expect(exporter.addMedia).toHaveBeenCalledWith(
      expect.any(String),
      'binary-data'
    );
  });

  it('returns null without referencing media when contents are empty', () => {
    const exporter = makeExporter();
    const result = embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: [{ name: 'image.png', contents: '' }],
      filePath: 'image.png',
      workspace: makeWorkspace(),
    });

    expect(result).toBeNull();
    expect(exporter.addMedia).not.toHaveBeenCalled();
  });
});

describe('embedFile — disk-backed (spilled) zip entries', () => {
  it('resolves a spilled image lazily from disk and embeds its real bytes', async () => {
    const spill = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-spill-'));
    const imageBytes = Buffer.alloc(64, 7);
    const zip = zipSync(
      { 'chapter1/image.png': new Uint8Array(imageBytes) },
      { level: 0 }
    );

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, true, new CardOption({}), spill);

    // The bytes are on disk; the in-memory entry reads them lazily.
    expect(fs.existsSync(path.join(spill, 'chapter1/image.png'))).toBe(true);

    const captured: Buffer[] = [];
    const exporter = {
      firstDeckName: 'deck',
      workspace: '/tmp',
      media: [],
      addMedia: vi.fn((_name: string, contents: Buffer) => {
        captured.push(Buffer.from(contents));
        return '/tmp/x.png';
      }),
    } as unknown as CustomExporter;

    const result = embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: handler.files,
      filePath: 'chapter1/image.png',
      // A location that does not exist so getFile falls through to the
      // in-memory (now disk-backed) entry, exercising the lazy read.
      workspace: {
        location: '/nonexistent-workspace-xyzzy',
      } as unknown as Workspace,
    });

    expect(result).not.toBeNull();
    expect(captured).toHaveLength(1);
    expect(captured[0]).toEqual(imageBytes);
  });
});

describe('embedFile — workspace containment', () => {
  it('does not read a file from a sibling directory that shares the workspace prefix', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-containment-'));
    const workspaceDir = path.join(root, 'ws');
    const siblingDir = path.join(root, 'ws-other');
    fs.mkdirSync(workspaceDir);
    fs.mkdirSync(siblingDir);
    fs.writeFileSync(path.join(siblingDir, 'secret.png'), 'sibling-bytes');
    const exporter = makeExporter();
    try {
      const result = embedFile({
        session: new EmbedFileSession(),
        exporter,
        files: [],
        filePath: '../ws-other/secret.png',
        workspace: { location: workspaceDir } as unknown as Workspace,
      });

      expect(result).toBeNull();
      expect(exporter.addMedia).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('still reads a file inside the workspace', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-containment-'));
    fs.writeFileSync(path.join(root, 'figure.png'), 'inside-bytes');
    const exporter = makeExporter();
    try {
      embedFile({
        session: new EmbedFileSession(),
        exporter,
        files: [],
        filePath: 'figure.png',
        workspace: { location: root } as unknown as Workspace,
      });

      expect(exporter.addMedia).toHaveBeenCalledWith(
        expect.any(String),
        Buffer.from('inside-bytes')
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('embedFile — one session per conversion', () => {
  const countingFile = (name: string, bytes: string) => {
    const reads = { count: 0 };
    const file = { name } as { name: string; contents?: string };
    Object.defineProperty(file, 'contents', {
      enumerable: true,
      get() {
        reads.count++;
        return bytes;
      },
    });
    return { file, reads };
  };

  it('writes a repeated reference once and returns the same name each time', () => {
    const session = new EmbedFileSession();
    const exporter = makeExporter();
    const files = [{ name: 'pics/a.png', contents: 'a-bytes' }];
    const embed = () =>
      embedFile({
        session,
        exporter,
        files,
        filePath: 'pics/a.png',
        workspace: makeWorkspace(),
      });

    const first = embed();
    const second = embed();

    expect(second).toBe(first);
    expect(exporter.addMedia).toHaveBeenCalledTimes(1);
  });

  it('embeds again for a different output workspace', () => {
    const session = new EmbedFileSession();
    const files = [{ name: 'pics/a.png', contents: 'a-bytes' }];
    const first = makeExporter();
    const second = {
      ...makeExporter(),
      workspace: '/tmp/batch-subdir',
    } as unknown as CustomExporter;

    for (const exporter of [first, second]) {
      embedFile({
        session,
        exporter,
        files,
        filePath: 'pics/a.png',
        workspace: makeWorkspace(),
      });
    }

    expect(first.addMedia).toHaveBeenCalledTimes(1);
    expect(second.addMedia).toHaveBeenCalledTimes(1);
  });

  it('picks the first of two entries with the same exact name', () => {
    const exporter = makeExporter();

    embedFile({
      session: new EmbedFileSession(),
      exporter,
      files: [
        { name: 'pics/a.png', contents: 'first-bytes' },
        { name: 'pics/a.png', contents: 'second-bytes' },
      ],
      filePath: 'pics/a.png',
      workspace: makeWorkspace(),
    });

    expect(exporter.addMedia).toHaveBeenCalledWith(
      expect.any(String),
      'first-bytes'
    );
  });

  it('finds a file added to the list after the first lookup', () => {
    const session = new EmbedFileSession();
    const exporter = makeExporter();
    const files = [{ name: 'pics/a.png', contents: 'a-bytes' }];
    embedFile({
      session,
      exporter,
      files,
      filePath: 'pics/a.png',
      workspace: makeWorkspace(),
    });
    files.push({ name: 'pics/b.png', contents: 'b-bytes' });

    const result = embedFile({
      session,
      exporter,
      files,
      filePath: 'pics/b.png',
      workspace: makeWorkspace(),
    });

    expect(result).toMatch(/\.png$/);
    expect(exporter.addMedia).toHaveBeenLastCalledWith(
      expect.any(String),
      'b-bytes'
    );
  });

  it('reads a lazily loaded entry once per embed', () => {
    const { file, reads } = countingFile('pics/a.png', 'a-bytes');

    embedFile({
      session: new EmbedFileSession(),
      exporter: makeExporter(),
      files: [file],
      filePath: 'pics/a.png',
      workspace: makeWorkspace(),
    });

    expect(reads.count).toBe(1);
  });

  it('logs misses once with the count and the first five paths', () => {
    const session = new EmbedFileSession();
    for (let i = 0; i < 7; i++) {
      embedFile({
        session,
        exporter: makeExporter(),
        files: [{ name: 'pics/a.png', contents: 'a-bytes' }],
        filePath: `gone-${i}.png`,
        workspace: makeWorkspace(),
      });
    }
    expect(console.debug).not.toHaveBeenCalled();

    session.logMissing(1);
    session.logMissing(1);

    expect(vi.mocked(console.debug).mock.calls).toEqual([
      [
        JSON.stringify({
          hint: 'Missing relative paths',
          missingCount: 7,
          missingSample: [
            'gone-0.png',
            'gone-1.png',
            'gone-2.png',
            'gone-3.png',
            'gone-4.png',
          ],
          fileCount: 1,
        }),
      ],
    ]);
  });
});

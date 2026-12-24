import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { unpack, UnpackLimits } from './unpack';
import { RECOVERY_TOO_LARGE_MESSAGE } from './ZipRecoveryTooLargeError';

describe('unpack', () => {
  let scripts: string;
  let workspace: string;
  let archive: string;

  function fakeTar(body: string): string {
    const script = path.join(scripts, 'tar.sh');
    fs.writeFileSync(script, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return script;
  }

  function limits(overrides: Partial<UnpackLimits>): UnpackLimits {
    return {
      tarPath: '/bin/false',
      maxBytes: 1_000_000,
      maxEntries: 1000,
      maxTotalEntries: 2000,
      timeoutMs: 20_000,
      checkIntervalMs: 10,
      killGraceMs: 5000,
      ...overrides,
    };
  }

  beforeEach(() => {
    scripts = fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-scripts-'));
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'unpack-workspace-'));
    archive = path.join(workspace, 'upload-copy');
    fs.writeFileSync(archive, 'the uploaded archive');
  });

  function removeDeepTree(tree: string) {
    if (!fs.existsSync(tree)) return;
    const options = { cwd: path.dirname(tree) };
    execFileSync('chmod', ['-R', 'u+rwx', '--', path.basename(tree)], options);
    execFileSync('rm', ['-rf', '--', path.basename(tree)], options);
  }

  afterEach(() => {
    fs.rmSync(scripts, { recursive: true, force: true });
    removeDeepTree(workspace);
  });

  it('returns what was extracted, without its own temp files, even when the tool exits with an error', async () => {
    const tarPath = fakeTar('printf hello > page.html\nexit 1');

    const { files } = await unpack(archive, workspace, limits({ tarPath }));

    expect(files.map((f) => path.basename(f.name))).toEqual(['page.html']);
    expect(files[0].size).toBe(5);
    expect(Buffer.from(files[0].contents as Uint8Array).toString()).toBe(
      'hello'
    );
  });

  it('stops the tool and removes its output once the extracted size passes the budget', async () => {
    const tarPath = fakeTar('head -c 5000 /dev/zero > big.bin\nexec sleep 30');

    await expect(
      unpack(archive, workspace, limits({ tarPath, maxBytes: 1000 }))
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('rejects output over the budget that finishes between size checks', async () => {
    const tarPath = fakeTar('head -c 5000 /dev/zero > big.bin');

    await expect(
      unpack(
        archive,
        workspace,
        limits({ tarPath, maxBytes: 1000, checkIntervalMs: 60_000 })
      )
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('does not count the uploaded archive against the budget', async () => {
    const tarPath = fakeTar('printf hi > page.html');
    fs.writeFileSync(archive, Buffer.alloc(5000));

    const { files } = await unpack(
      archive,
      workspace,
      limits({ tarPath, maxBytes: 1000 })
    );

    expect(files.map((f) => path.basename(f.name))).toEqual(['page.html']);
  });

  it('stops the tool once it has written more entries than the cap', async () => {
    const tarPath = fakeTar(
      'for n in 1 2 3 4 5 6; do mkdir d$n; printf x > d$n/page.html; done\nexec sleep 30'
    );

    await expect(
      unpack(archive, workspace, limits({ tarPath, maxEntries: 5 }))
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('rejects more extracted files than the cap that finish between checks', async () => {
    const tarPath = fakeTar(
      'for n in 1 2 3 4; do printf x > page$n.html; done'
    );

    await expect(
      unpack(
        archive,
        workspace,
        limits({ tarPath, maxEntries: 3, checkIntervalMs: 60_000 })
      )
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('stops the tool once it has written more symlinks than the cap', async () => {
    const tarPath = fakeTar(
      'for n in 1 2 3 4 5 6; do ln -s /nowhere link$n; done\nexec sleep 30'
    );

    await expect(
      unpack(
        archive,
        workspace,
        limits({ tarPath, maxEntries: 5, timeoutMs: 60_000 })
      )
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it.each([
    ['symlinks', 'for n in 1 2 3 4; do ln -s /nowhere link$n; done', 1000],
    ['empty directories', 'for n in 1 2 3 4; do mkdir dir$n; done', 3],
  ])(
    'rejects more extracted %s than the cap that finish between checks',
    async (_label, script, maxTotalEntries) => {
      const tarPath = fakeTar(script);

      await expect(
        unpack(
          archive,
          workspace,
          limits({
            tarPath,
            maxEntries: 3,
            maxTotalEntries,
            checkIntervalMs: 60_000,
          })
        )
      ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

      expect(fs.existsSync(workspace)).toBe(false);
    }
  );

  it('counts and returns archive entries named like its logs or the archive copy', async () => {
    const tarPath = fakeTar(
      'for name in tar_stdout.log tar_stderr.log upload-copy; do printf x > $name; done'
    );

    const { files, entries } = await unpack(
      archive,
      workspace,
      limits({ tarPath })
    );

    expect(files.map((f) => path.basename(f.name)).sort()).toEqual([
      'tar_stderr.log',
      'tar_stdout.log',
      'upload-copy',
    ]);
    expect(entries).toBe(3);
  });

  it('stops the tool once a directory it wrote cannot be read while it runs', async () => {
    const tarPath = fakeTar('mkdir locked\nchmod 000 locked\nexec sleep 30');

    await expect(
      unpack(archive, workspace, limits({ tarPath, timeoutMs: 60_000 }))
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('stops the tool once output past the budget sits beside an unreadable directory', async () => {
    const tarPath = fakeTar(
      'head -c 5000 /dev/zero > big.bin\nmkdir -p a/locked\nchmod 000 a/locked\nexec sleep 30'
    );

    await expect(
      unpack(
        archive,
        workspace,
        limits({ tarPath, maxBytes: 1000, timeoutMs: 60_000 })
      )
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('removes a refused output nested deeper than the longest path the system accepts', async () => {
    const tarPath = fakeTar(
      [
        'i=0',
        'while [ $i -lt 300 ]; do',
        '  mkdir nested-directory-name || exit 1',
        '  cd nested-directory-name || exit 1',
        '  i=$((i + 1))',
        'done',
        'printf x > page.html',
        'chmod 000 .',
      ].join('\n')
    );

    await expect(
      unpack(archive, workspace, limits({ tarPath, checkIntervalMs: 60_000 }))
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('keeps an extraction at the entry cap, not counting its own logs', async () => {
    const tarPath = fakeTar(
      'for n in 1 2 3; do printf x > page$n.html; done\nsleep 0.2'
    );

    const { files, entries } = await unpack(
      archive,
      workspace,
      limits({ tarPath, maxEntries: 3 })
    );

    expect(files).toHaveLength(3);
    expect(entries).toBe(3);
  });

  it('reports every entry it wrote, directories apart from the rest', async () => {
    const tarPath = fakeTar(
      'mkdir empty pages\nln -s /nowhere link\nprintf x > pages/page.html'
    );

    const { files, entries, directories } = await unpack(
      archive,
      workspace,
      limits({ tarPath })
    );

    expect(files.map((f) => path.basename(f.name))).toEqual(['page.html']);
    expect({ entries, directories }).toEqual({ entries: 2, directories: 2 });
  });

  it('keeps an extraction of as many files as the cap spread over nested folders', async () => {
    const tarPath = fakeTar(
      'mkdir -p a/b c\nprintf x > a/b/page1.html\nprintf x > a/page2.html\nprintf x > c/page3.html'
    );

    const { files, entries, directories } = await unpack(
      archive,
      workspace,
      limits({ tarPath, maxEntries: 3, maxTotalEntries: 6 })
    );

    expect(files).toHaveLength(3);
    expect({ entries, directories }).toEqual({ entries: 3, directories: 3 });
  });

  it.each([
    ['while it runs', 10, 'exec sleep 30'],
    ['between checks', 60_000, ''],
  ])(
    'refuses a flood of directories %s',
    async (_label, checkIntervalMs, tail) => {
      const tarPath = fakeTar(
        `for n in 1 2 3 4 5 6 7; do mkdir dir$n; done\nprintf x > page.html\n${tail}`
      );

      await expect(
        unpack(
          archive,
          workspace,
          limits({
            tarPath,
            maxEntries: 3,
            maxTotalEntries: 6,
            checkIntervalMs,
            timeoutMs: 60_000,
          })
        )
      ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

      expect(fs.existsSync(workspace)).toBe(false);
    }
  );

  it('passes on a failure to list what it extracted, and still removes the output', async () => {
    const tarPath = fakeTar('printf x > page.html');
    const ioFault = Object.assign(new Error('i/o fault'), { code: 'EIO' });
    const readdir = fs.promises.readdir;
    const spy = vi
      .spyOn(fs.promises, 'readdir')
      .mockImplementation(((...args: Parameters<typeof readdir>) =>
        args[1] == null
          ? Promise.reject(ioFault)
          : readdir(...args)) as typeof readdir);

    try {
      await expect(
        unpack(archive, workspace, limits({ tarPath }))
      ).rejects.toBe(ioFault);
    } finally {
      spy.mockRestore();
    }

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('removes the output and refuses it when a directory it wrote cannot be read', async () => {
    const tarPath = fakeTar(
      'mkdir -p locked/inner\nprintf x > locked/inner/page.html\nchmod 000 locked'
    );

    await expect(
      unpack(archive, workspace, limits({ tarPath, checkIntervalMs: 60_000 }))
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);

    expect(fs.existsSync(workspace)).toBe(false);
  });

  it('stops a tool that runs past the deadline', async () => {
    const tarPath = fakeTar('exec sleep 30');

    await expect(
      unpack(archive, workspace, limits({ tarPath, timeoutMs: 100 }))
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);
  });

  it('does not hang when a stopped tool leaves its output pipes open', async () => {
    const tarPath = fakeTar('sleep 2 &\nexec sleep 30');

    await expect(
      unpack(
        archive,
        workspace,
        limits({ tarPath, timeoutMs: 50, killGraceMs: 50 })
      )
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);
  });

  it('rejects when the workspace is gone, without a stray log-file error', async () => {
    const tarPath = fakeTar('exit 0');
    const missing = path.join(workspace, 'missing');

    await expect(
      unpack(archive, missing, limits({ tarPath }))
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await new Promise((settle) => setTimeout(settle, 20));
  });

  it('rejects when the tool cannot start', async () => {
    await expect(
      unpack(
        archive,
        workspace,
        limits({ tarPath: path.join(scripts, 'missing') })
      )
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a tool that cannot start only once its log files are closed', async () => {
    const tarPath = path.join(scripts, 'missing');

    for (let attempt = 0; attempt < 20; attempt++) {
      const attemptWorkspace = fs.mkdtempSync(path.join(workspace, 'try-'));
      const attemptArchive = path.join(attemptWorkspace, 'upload-copy');
      fs.writeFileSync(attemptArchive, 'the uploaded archive');

      await expect(
        unpack(attemptArchive, attemptWorkspace, limits({ tarPath }))
      ).rejects.toMatchObject({ code: 'ENOENT' });

      expect(fs.readdirSync(attemptWorkspace).sort()).toEqual([
        'extracted',
        'tar_stderr.log',
        'tar_stdout.log',
        'upload-copy',
      ]);
      fs.rmSync(attemptWorkspace, { recursive: true });
    }
  });

  describe('duration line', () => {
    async function toolLines(run: () => Promise<unknown>): Promise<string[]> {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      try {
        await run().catch(() => undefined);
        // the line is written when the killed tool closes
        await vi.waitFor(() =>
          expect(
            info.mock.calls.filter((c) => String(c[0]).startsWith('[tool]'))
          ).toHaveLength(1)
        );
        return info.mock.calls
          .map((c) => String(c[0]))
          .filter((l) => l.startsWith('[tool]'));
      } finally {
        info.mockRestore();
      }
    }

    it('reports the deadline kill as a timeout', async () => {
      const tarPath = fakeTar('exec sleep 30');
      const lines = await toolLines(() =>
        unpack(archive, workspace, limits({ tarPath, timeoutMs: 100 }))
      );
      expect(lines).toEqual([
        expect.stringMatching(
          /^\[tool\] name=tar lane=none outcome=timeout run_ms=\d+ exit_ms=\d+$/
        ),
      ]);
    });

    it('reports the size-limit kill as a failure, not a timeout', async () => {
      const tarPath = fakeTar(
        'head -c 5000 /dev/zero > big.bin\nexec sleep 30'
      );
      const lines = await toolLines(() =>
        unpack(archive, workspace, limits({ tarPath, maxBytes: 1000 }))
      );
      expect(lines).toEqual([
        expect.stringMatching(
          /^\[tool\] name=tar lane=none outcome=failed run_ms=\d+ exit_ms=\d+$/
        ),
      ]);
    });
  });
});

import { vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractPdfImages,
  MIN_PDF_IMAGE_BYTES,
  MAX_PDF_IMAGES,
  PdfImagesRunner,
  runImageTool,
  runPdfImages,
} from './extractPdfImages';

const hasPdfimages = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].some(
  (dir) => fs.existsSync(path.join(dir, 'pdfimages'))
);

const itIfPdfimages = hasPdfimages ? it : it.skip;

const PDF_WITH_ONE_IMAGE = path.join(
  __dirname,
  '../../test/fixtures/pdf-landscape-image.pdf'
);

function fakeRunner(files: Record<string, number | Buffer>): PdfImagesRunner {
  return async (_pdfPath, outputRoot) => {
    for (const [suffix, sizeOrBytes] of Object.entries(files)) {
      const contents = Buffer.isBuffer(sizeOrBytes)
        ? sizeOrBytes
        : Buffer.alloc(sizeOrBytes, 1);
      await fs.promises.writeFile(`${outputRoot}${suffix}`, contents);
    }
  };
}

describe('extractPdfImages', () => {
  it('collects figures with their 0-based page index', async () => {
    const images = await extractPdfImages(
      Buffer.from('%PDF-fake'),
      fakeRunner({
        '-001-000.png': MIN_PDF_IMAGE_BYTES,
        '-003-001.png': MIN_PDF_IMAGE_BYTES + 10,
      })
    );

    expect(images.map((i) => i.pageIndex)).toEqual([0, 2]);
    expect(images[0].name).toMatch(/-001-000\.png$/);
    expect(images[1].contents).toHaveLength(MIN_PDF_IMAGE_BYTES + 10);
  });

  it('drops page furniture below the size floor', async () => {
    const images = await extractPdfImages(
      Buffer.from('%PDF-fake'),
      fakeRunner({
        '-001-000.png': 100,
        '-001-001.png': MIN_PDF_IMAGE_BYTES,
      })
    );

    expect(images).toHaveLength(1);
    expect(images[0].name).toMatch(/-001-001\.png$/);
  });

  it('caps the number of images taken from one PDF', async () => {
    const files: Record<string, number> = {};
    for (let i = 0; i < MAX_PDF_IMAGES + 5; i++) {
      files[`-001-${String(i).padStart(3, '0')}.png`] = MIN_PDF_IMAGE_BYTES;
    }

    const images = await extractPdfImages(
      Buffer.from('%PDF-fake'),
      fakeRunner(files)
    );

    expect(images).toHaveLength(MAX_PDF_IMAGES);
  });

  it('returns an empty list when the extractor fails', async () => {
    const images = await extractPdfImages(Buffer.from('%PDF-fake'), () =>
      Promise.reject(new Error('spawn pdfimages ENOENT'))
    );

    expect(images).toEqual([]);
  });

  it('ignores files that do not match the pdfimages naming scheme', async () => {
    const images = await extractPdfImages(
      Buffer.from('%PDF-fake'),
      fakeRunner({ '-junk.txt': MIN_PDF_IMAGE_BYTES })
    );

    expect(images).toEqual([]);
  });

  it('cleans up its temp directory', async () => {
    const before = fs
      .readdirSync(path.join(require('node:os').tmpdir()))
      .filter((d) => d.startsWith('pdf-images-')).length;

    await extractPdfImages(
      Buffer.from('%PDF-fake'),
      fakeRunner({ '-001-000.png': MIN_PDF_IMAGE_BYTES })
    );

    const after = fs
      .readdirSync(path.join(require('node:os').tmpdir()))
      .filter((d) => d.startsWith('pdf-images-')).length;
    expect(after).toBeLessThanOrEqual(before);
  });

  it('logs how long pdfimages ran, so its time limit can be read from production', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await extractPdfImages(
        Buffer.from('%PDF-fake'),
        fakeRunner({ '-001-000.png': MIN_PDF_IMAGE_BYTES })
      );

      expect(info.mock.calls).toEqual([
        [expect.stringMatching(/^\[pdf\] pdfimages outcome=ok run_ms=\d+$/)],
      ]);
    } finally {
      info.mockRestore();
    }
  });

  it('logs the run time of a pdfimages run that failed', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await extractPdfImages(Buffer.from('%PDF-fake'), () =>
        Promise.reject(new Error('pdfimages timed out'))
      );

      expect(info.mock.calls).toEqual([
        [
          expect.stringMatching(
            /^\[pdf\] pdfimages outcome=failed run_ms=\d+$/
          ),
        ],
      ]);
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('runPdfImages', () => {
  itIfPdfimages(
    'runs the real pdfimages with arguments that name files the way extraction reads them',
    async () => {
      const dir = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'pdf-images-args-')
      );
      try {
        await runPdfImages(PDF_WITH_ONE_IMAGE, path.join(dir, 'img'));

        expect(await fs.promises.readdir(dir)).toEqual(['img-001-000.png']);
      } finally {
        await fs.promises.rm(dir, { recursive: true, force: true });
      }
    }
  );
});

async function toolPid(pidFile: string): Promise<number> {
  for (;;) {
    const pid = await fs.promises.readFile(pidFile, 'utf8').catch(() => '');
    if (pid !== '') return Number(pid);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('runImageTool', () => {
  const NOISY_THEN_EXIT =
    "process.stderr.write('x'.repeat(4 * 1024 * 1024), () => process.exit(0))";

  it('finishes when the tool prints more than a pipe holds', async () => {
    await expect(
      runImageTool(process.execPath, ['-e', NOISY_THEN_EXIT], 20_000)
    ).resolves.toBeUndefined();
  });

  it('kills a tool that overruns the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pdf-tool-'));
    const written = path.join(dir, 'written');
    const pidFile = path.join(dir, 'pid');
    try {
      const run = runImageTool(
        '/bin/sh',
        [
          '-c',
          `echo $$ > ${written}; mv ${written} ${pidFile}; exec /bin/sleep 30`,
        ],
        200
      );
      const outcome = expect(run).rejects.toThrow('sh timed out');
      const pid = await toolPid(pidFile);

      vi.advanceTimersByTime(200);

      await outcome;
      expect(spawnSync('kill', ['-0', String(pid)]).status).not.toBe(0);
    } finally {
      vi.useRealTimers();
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects when the tool exits with a failure code', async () => {
    await expect(
      runImageTool(process.execPath, ['-e', 'process.exit(3)'], 20_000)
    ).rejects.toThrow('exited with code 3');
  });
});

describe('runImageTool duration logging', () => {
  it('adds no [tool] line, because extractPdfImages already logs [pdf] pdfimages', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await runImageTool(process.execPath, ['-e', '0']);
      await expect(
        runImageTool(process.execPath, ['-e', 'process.exit(4)'])
      ).rejects.toThrow(/exited with code 4/);
      expect(info.mock.calls.map((c) => String(c[0]))).toEqual([]);
    } finally {
      info.mockRestore();
    }
  });
});

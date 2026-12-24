import { vi, type Mock, type MockedFunction } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import * as childProcess from 'child_process';
import fsPromises from 'fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { convertPPTToPDF, NotAPowerPointFileError } from './ConvertPPTToPDF';
import Workspace from '../../../lib/parser/WorkSpace';
import { isWorkerTerminationError } from '../../../lib/workerTermination';
import { TOOL_TIMEOUT_MS } from '../../../lib/subprocess/killOnTimeout';

vi.mock('child_process', async () => ({
  ...(await vi.importActual<typeof import('child_process')>('child_process')),
  spawn: vi.fn(),
  spawnSync: vi.fn(() => ({ status: 0, signal: null })),
}));

vi.mock('fs/promises', async () => {
  const actual =
    await vi.importActual<typeof import('fs/promises')>('fs/promises');
  const writeFile = vi.fn().mockResolvedValue(undefined);
  const readFile = vi.fn().mockResolvedValue(Buffer.from('pdf-bytes'));
  const mkdir = vi.fn().mockResolvedValue(undefined);
  const mocked = { ...actual, writeFile, readFile, mkdir };
  return { ...mocked, default: mocked };
});

const mockedSpawn = childProcess.spawn as MockedFunction<
  typeof childProcess.spawn
>;

function makeProcess(
  stderr: string,
  exitCode: number | null,
  signal: NodeJS.Signals | null = null
): childProcess.ChildProcess {
  const proc = new EventEmitter() as childProcess.ChildProcess;
  const stdoutEmitter = new EventEmitter();
  const stderrEmitter = new EventEmitter();
  (proc as unknown as { stdout: EventEmitter; stderr: EventEmitter }).stdout =
    stdoutEmitter;
  (proc as unknown as { stdout: EventEmitter; stderr: EventEmitter }).stderr =
    stderrEmitter;

  setImmediate(() => {
    if (stderr) {
      stderrEmitter.emit('data', Buffer.from(stderr));
    }
    proc.emit('close', exitCode, signal);
  });

  return proc;
}

const makeFailingProcess = makeProcess;

function spawnedArgs(callIndex: number): string[] {
  return mockedSpawn.mock.calls[callIndex][1] as string[];
}

function profileDirOf(args: string[]): string {
  const arg = args.find((a) => a.startsWith('-env:UserInstallation='));
  if (arg == null) throw new Error('no UserInstallation argument');
  return fileURLToPath(arg.slice('-env:UserInstallation='.length));
}

const mockedWriteFile = fsPromises.writeFile as unknown as Mock;

const pptxBytes = Buffer.from(
  zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'ppt/presentation.xml': strToU8('<p:presentation/>'),
  })
);
const binaryPptBytes = Buffer.concat([
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  Buffer.alloc(504),
]);
const htmlBytes = Buffer.from(
  '<!doctype html><html><body><img src="http://127.0.0.1/x.png"></body></html>'
);
const odpBytes = Buffer.from(
  zipSync({
    mimetype: strToU8('application/vnd.oasis.opendocument.presentation'),
    'content.xml': strToU8('<office:document-content/>'),
  })
);
const decoyZipBytes = Buffer.from(
  zipSync({
    'x/ppt/presentation.xml': strToU8('<p:presentation/>'),
    'content.xml': strToU8('<office:document-content/>'),
  })
);

describe('convertPPTToPDF', () => {
  const workspace = { location: '/tmp/test-ws' } as Workspace;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('surfaces the subprocess stderr and exit code on failure', async () => {
    const stderr = 'unoconv: Cannot connect to a running LibreOffice instance.';
    mockedSpawn.mockReturnValue(makeFailingProcess(stderr, 251));

    const result = await convertPPTToPDF(
      'slides.pptx',
      pptxBytes,
      workspace
    ).then(
      () => ({ rejected: false, message: '' }),
      (err: Error) => ({ rejected: true, message: err.message })
    );

    expect(result.rejected).toBe(true);
    expect(result.message).toContain('251');
    expect(result.message).toContain(stderr);
  });

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'reports a %s kill during a restart as an interrupted conversion',
    async (signal) => {
      vi.spyOn(console, 'info').mockImplementation(() => {});
      mockedSpawn.mockReturnValue(makeProcess('', null, signal));

      const err = await convertPPTToPDF(
        'slides.pptx',
        pptxBytes,
        workspace
      ).catch((e: unknown) => e);

      expect(isWorkerTerminationError(err)).toBe(true);
    }
  );

  it('kills LibreOffice once it has run past the tool limit and fails the conversion', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const proc = Object.assign(new EventEmitter(), {
      pid: 99999998,
      exitCode: null,
      signalCode: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }) as unknown as childProcess.ChildProcess;
    proc.kill = (signal) => proc.emit('close', null, signal);
    mockedSpawn.mockReturnValue(proc);
    try {
      const result = convertPPTToPDF('slides.pptx', pptxBytes, workspace).catch(
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);

      const err = await result;
      expect(isWorkerTerminationError(err)).toBe(false);
      expect((err as Error).message).toContain('Conversion failed');
      expect(childProcess.spawnSync).toHaveBeenCalledWith(
        '/usr/bin/pkill',
        ['-KILL', '-P', '99999998'],
        expect.anything()
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('still reports a SIGKILL as a failed conversion', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockedSpawn.mockReturnValue(makeProcess('', null, 'SIGKILL'));

    const err = await convertPPTToPDF(
      'slides.pptx',
      pptxBytes,
      workspace
    ).catch((e: unknown) => e);

    expect(isWorkerTerminationError(err)).toBe(false);
    expect((err as Error).message).toContain('Conversion failed');
  });

  it('logs the subprocess stderr to the server console on failure', async () => {
    const stderr = 'unoconv: Document export failed.';
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockedSpawn.mockReturnValue(makeFailingProcess(stderr, 251));

    await convertPPTToPDF('slides.pptx', pptxBytes, workspace).catch(
      () => undefined
    );

    const logged = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logged).toContain(stderr);
    expect(logged).toContain('251');

    errorSpy.mockRestore();
  });

  it('converts headlessly with an isolated profile per invocation', async () => {
    mockedSpawn.mockReturnValue(makeProcess('', 0));

    const result = await convertPPTToPDF('slides.pptx', pptxBytes, workspace);

    expect(result).toEqual(Buffer.from('pdf-bytes'));
    const [bin] = mockedSpawn.mock.calls[0];
    expect(String(bin)).toContain('soffice');
    const args = spawnedArgs(0);
    expect(args).toEqual(
      expect.arrayContaining(['--headless', '--convert-to', 'pdf', '--outdir'])
    );
    expect(args.some((a) => a.startsWith('-env:UserInstallation=file:'))).toBe(
      true
    );
  });

  it('uses a different profile directory on every invocation', async () => {
    mockedSpawn.mockReturnValueOnce(makeProcess('', 0));
    mockedSpawn.mockReturnValueOnce(makeProcess('', 0));

    await convertPPTToPDF('a.pptx', pptxBytes, workspace);
    await convertPPTToPDF('b.pptx', pptxBytes, workspace);

    const profileOf = (args: string[]) =>
      args.find((a) => a.startsWith('-env:UserInstallation='));
    const first = profileOf(spawnedArgs(0));
    const second = profileOf(spawnedArgs(1));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first).not.toEqual(second);
  });

  it.each([
    ['renamed HTML as .pptx', 'slides.pptx', htmlBytes],
    ['renamed HTML as .ppt', 'slides.ppt', htmlBytes],
    ['renamed OpenDocument presentation', 'slides.pptx', odpBytes],
    [
      'zip naming the presentation part only inside a folder',
      'slides.pptx',
      decoyZipBytes,
    ],
  ])('refuses a %s before LibreOffice starts', async (_label, name, bytes) => {
    mockedSpawn.mockReturnValue(makeProcess('', 0));

    await expect(
      convertPPTToPDF(name, bytes, workspace)
    ).rejects.toBeInstanceOf(NotAPowerPointFileError);
    expect(mockedSpawn).not.toHaveBeenCalled();
    expect(mockedWriteFile).not.toHaveBeenCalled();
  });

  it.each([
    ['a .pptx', 'slides.pptx', pptxBytes, 'Impress MS PowerPoint 2007 XML'],
    ['a .ppt', 'slides.ppt', binaryPptBytes, 'MS PowerPoint 97'],
    [
      'a .pptx saved under a .ppt name',
      'slides.ppt',
      pptxBytes,
      'Impress MS PowerPoint 2007 XML',
    ],
  ])(
    'names the PowerPoint import filter for %s',
    async (_label, name, bytes, filter) => {
      mockedSpawn.mockReturnValue(makeProcess('', 0));

      await convertPPTToPDF(name, bytes, workspace);

      expect(spawnedArgs(0)).toContain(`--infilter=${filter}`);
    }
  );

  it('blocks links to content outside the upload before LibreOffice starts', async () => {
    mockedSpawn.mockReturnValue(makeProcess('', 0));

    await convertPPTToPDF('slides.pptx', pptxBytes, workspace);

    const settingsPath = path.join(
      profileDirOf(spawnedArgs(0)),
      'user',
      'registrymodifications.xcu'
    );
    const settingsWrite = mockedWriteFile.mock.calls.findIndex(
      ([target]) => target === settingsPath
    );
    expect(settingsWrite).toBeGreaterThanOrEqual(0);
    expect(String(mockedWriteFile.mock.calls[settingsWrite][1])).toMatch(
      /<item oor:path="\/org\.openoffice\.Office\.Common\/Security\/Scripting">\s*<prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse">\s*<value>true<\/value>/
    );
    expect(
      mockedWriteFile.mock.invocationCallOrder[settingsWrite]
    ).toBeLessThan(mockedSpawn.mock.invocationCallOrder[0]);
  });

  it('does not start LibreOffice when the link block cannot be written', async () => {
    mockedWriteFile.mockImplementation(async (target: unknown) => {
      if (String(target).endsWith('registrymodifications.xcu')) {
        throw new Error('EACCES');
      }
    });
    mockedSpawn.mockReturnValue(makeProcess('', 0));

    try {
      await expect(
        convertPPTToPDF('slides.pptx', pptxBytes, workspace)
      ).rejects.toThrow(/EACCES/);
      expect(mockedSpawn).not.toHaveBeenCalled();
    } finally {
      mockedWriteFile.mockReset();
      mockedWriteFile.mockResolvedValue(undefined);
    }
  });

  it('rejects instead of hanging when exit 0 produced no PDF', async () => {
    (fsPromises.readFile as unknown as Mock).mockRejectedValueOnce(
      Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    );
    mockedSpawn.mockReturnValue(makeProcess('', 0));

    await expect(
      convertPPTToPDF('slides.pptx', pptxBytes, workspace)
    ).rejects.toThrow(/no PDF/i);
  });
});

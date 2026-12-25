import { vi, type MockedFunction } from 'vitest';
vi.mock('../../lib/conversionPool', () => ({
  runUploadGeneration: vi.fn(),
}));

vi.mock('../../lib/parser/WorkSpace');

import type express from 'express';
import GeneratePackagesUseCase from './GeneratePackagesUseCase';
import { INTERNAL_FAULT_MESSAGE } from '../../lib/errors/internalFault';
import { sendErrorResponse } from '../../routes/middleware/ErrorHandler';
import { runUploadGeneration } from '../../lib/conversionPool';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { UploadedFile } from '../../lib/storage/types';
import { EmptyDeckError } from '../jobs/EmptyDeckError';
import { UploadFileUnavailableError } from './UploadFileUnavailableError';
import { UploadGenerationTask } from './uploadGenerationTypes';
import {
  buildPythonExitError,
  PythonExitError,
} from '../../lib/anki/buildPythonExitError';
import { jobFailureReasonFromError } from '../jobs/jobFailureReason';

const mockRunUploadGeneration = runUploadGeneration as MockedFunction<
  typeof runUploadGeneration
>;

function makeSettings(): CardOption {
  return new CardOption({});
}

function makeWorkspace(): Workspace {
  return {} as Workspace;
}

function makeFile(name: string): UploadedFile {
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype: 'text/plain',
    size: 0,
    stream: null as never,
    destination: '',
    filename: name,
    path: '',
    buffer: undefined as never,
    key: 'test-key',
  };
}

describe('GeneratePackagesUseCase', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('dispatches the generation task through the conversion pool', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: true,
      packages: [
        { name: 'notes.apkg', cardCount: 5, mcqCount: 0, mcqSkippedCount: 0 },
      ] as never,
      warnings: [],
    });
    const useCase = new GeneratePackagesUseCase();
    const files = [makeFile('notes.html')];
    const settings = makeSettings();
    const workspace = makeWorkspace();

    const result = await useCase.execute(false, files, settings, workspace);

    expect(mockRunUploadGeneration).toHaveBeenCalledTimes(1);
    const [task] = mockRunUploadGeneration.mock.calls[0];
    expect(task).toMatchObject({
      paying: false,
      files,
      settings,
      workspace,
      userId: null,
    });
    expect(result.packages).toHaveLength(1);
    expect(result.packages[0].name).toBe('notes.apkg');
    expect(result.warnings).toEqual([]);
  });

  it('passes paying and userId through to the pool task', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: true,
      packages: [],
      warnings: [],
    });
    const useCase = new GeneratePackagesUseCase();

    await useCase.execute(
      true,
      [makeFile('notes.html')],
      makeSettings(),
      makeWorkspace(),
      undefined,
      42,
      { requestId: 'req-0f1e2d3c' }
    );

    const [task] = mockRunUploadGeneration.mock.calls[0];
    expect(task).toMatchObject({
      paying: true,
      userId: 42,
      requestId: 'req-0f1e2d3c',
    });
  });

  it('forwards progress callbacks from the pool to onProgress', async () => {
    const onProgress = vi.fn();
    mockRunUploadGeneration.mockImplementationOnce(
      async (
        _task: UploadGenerationTask,
        progress?: (step: string) => void
      ) => {
        progress?.('Parsing notes.html');
        return { ok: true, packages: [], warnings: [] };
      }
    );
    const useCase = new GeneratePackagesUseCase();

    await useCase.execute(
      false,
      [makeFile('notes.html')],
      makeSettings(),
      makeWorkspace(),
      onProgress
    );

    expect(onProgress).toHaveBeenCalledWith('Parsing notes.html');
    const [, progressArg] = mockRunUploadGeneration.mock.calls[0];
    expect(typeof progressArg).toBe('function');
  });

  it('passes no progress callback when none is given', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: true,
      packages: [],
      warnings: [],
    });
    const useCase = new GeneratePackagesUseCase();

    await useCase.execute(
      false,
      [makeFile('notes.html')],
      makeSettings(),
      makeWorkspace()
    );

    const [, progressArg] = mockRunUploadGeneration.mock.calls[0];
    expect(progressArg).toBeUndefined();
  });

  it('rejects when the pool worker reports an error', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message: "Cannot read properties of undefined (reading 'name')",
      },
    });
    const useCase = new GeneratePackagesUseCase();

    await expect(
      useCase.execute(
        false,
        [makeFile('bad.html')],
        makeSettings(),
        makeWorkspace()
      )
    ).rejects.toThrow("Cannot read properties of undefined (reading 'name')");
  });

  it('keeps a Claude API error from the worker hidden from the client', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message:
          '429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limit for organization org-secret-workspace"}}',
        name: 'Error',
        claudeApiError: true,
      },
    });
    const useCase = new GeneratePackagesUseCase();
    const res = {
      headersSent: false,
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };

    const thrown = await useCase
      .execute(false, [makeFile('notes.pdf')], makeSettings(), makeWorkspace())
      .then(
        () => new Error('expected the use case to reject'),
        (err: Error) => err
      );
    sendErrorResponse(res as unknown as express.Response, thrown);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      code: 'unknown',
      message: INTERNAL_FAULT_MESSAGE,
    });
  });

  it('rejects when the pool run itself fails', async () => {
    mockRunUploadGeneration.mockRejectedValueOnce(new Error('Worker crashed'));
    const useCase = new GeneratePackagesUseCase();

    await expect(
      useCase.execute(
        false,
        [makeFile('crash.html')],
        makeSettings(),
        makeWorkspace()
      )
    ).rejects.toThrow('Worker crashed');
  });

  it('rejects with EmptyDeckError when the worker error is named EmptyDeckError', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message:
          'No cards found in your upload. Use .zip, .html, .md, or .csv.',
        name: 'EmptyDeckError',
      },
    });
    const useCase = new GeneratePackagesUseCase();

    await expect(
      useCase.execute(
        false,
        [makeFile('empty.html')],
        makeSettings(),
        makeWorkspace()
      )
    ).rejects.toBeInstanceOf(EmptyDeckError);
  });

  it('keeps the rescue candidates on a rebuilt EmptyDeckError', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message:
          'No cards found in your upload. Use .zip, .html, .md, or .csv.',
        name: 'EmptyDeckError',
        reason: 'no_toggles',
        rescueCandidates: [{ rule: 'heading', cards: 2 }],
      },
    });
    const useCase = new GeneratePackagesUseCase();

    await expect(
      useCase.execute(
        false,
        [makeFile('empty.html')],
        makeSettings(),
        makeWorkspace()
      )
    ).rejects.toMatchObject({
      reason: 'no_toggles',
      rescueCandidates: [{ rule: 'heading', cards: 2 }],
    });
  });

  it('rejects with a non-empty parser-crash error when the worker error has no message', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({ ok: false, error: {} });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(
        false,
        [makeFile('garbled.html')],
        makeSettings(),
        makeWorkspace()
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message.trim()).not.toBe('');
    expect((err as Error & { code?: string }).code).toBe('PARSER_CRASH');
  });

  it('rejects with a non-empty parser-crash error when the worker error message is blank', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: { message: '  ' },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(
        false,
        [makeFile('garbled.html')],
        makeSettings(),
        makeWorkspace()
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message.trim()).not.toBe('');
    expect((err as Error & { code?: string }).code).toBe('PARSER_CRASH');
  });

  it('preserves the markdown sourceFormat on EmptyDeckError across the pool boundary', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message:
          'No cards found in your upload. Use .zip, .html, .md, or .csv.',
        name: 'EmptyDeckError',
        sourceFormat: 'markdown',
      },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(
        false,
        [makeFile('flat-export.md')],
        makeSettings(),
        makeWorkspace()
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(EmptyDeckError);
    expect((err as EmptyDeckError).sourceFormat).toBe('markdown');
  });

  it('preserves the classified reason on EmptyDeckError across the pool boundary', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message:
          'No cards found in your upload. Use .zip, .html, .md, or .csv.',
        name: 'EmptyDeckError',
        reason: 'all_filtered',
      },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(false, [makeFile('notes.html')], makeSettings(), makeWorkspace())
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(EmptyDeckError);
    expect((err as EmptyDeckError).reason).toBe('all_filtered');
  });

  it('threads the worker emptyReason through for a zero-card success result', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: true,
      packages: [],
      warnings: [],
      emptyReason: 'no_toggles',
    });
    const useCase = new GeneratePackagesUseCase();

    const result = await useCase.execute(
      false,
      [makeFile('notes.zip')],
      makeSettings(),
      makeWorkspace()
    );

    expect(result.packages).toHaveLength(0);
    expect(result.emptyReason).toBe('no_toggles');
  });

  it('rejects with UploadFileUnavailableError when an upload temp file is gone and has no buffer', async () => {
    const useCase = new GeneratePackagesUseCase();
    const file = makeFile('lecture.zip');
    file.path = '/media/storage/uploads/does-not-exist-1234567890';
    file.buffer = undefined as never;

    const err = await useCase
      .execute(false, [file], makeSettings(), makeWorkspace())
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(UploadFileUnavailableError);
    expect((err as UploadFileUnavailableError).filename).toBe('lecture.zip');
  });

  it('does not dispatch the conversion pool when an upload temp file is unavailable', async () => {
    const useCase = new GeneratePackagesUseCase();
    const file = makeFile('lecture.zip');
    file.path = '/media/storage/uploads/does-not-exist-1234567890';
    file.buffer = undefined as never;

    await useCase
      .execute(false, [file], makeSettings(), makeWorkspace())
      .catch(() => undefined);

    expect(mockRunUploadGeneration).not.toHaveBeenCalled();
  });

  it('still dispatches when the temp file is gone but a buffer fallback was captured', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: true,
      packages: [],
      warnings: [],
    });
    const useCase = new GeneratePackagesUseCase();
    const file = makeFile('lecture.zip');
    file.path = '/media/storage/uploads/does-not-exist-1234567890';
    file.buffer = Buffer.from('fallback bytes');

    await useCase.execute(false, [file], makeSettings(), makeWorkspace());

    expect(mockRunUploadGeneration).toHaveBeenCalledTimes(1);
  });

  it('preserves error name on the rejected Error for non-EmptyDeckError named errors', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: { message: 'some message', name: 'CustomError' },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(false, [makeFile('other.html')], makeSettings(), makeWorkspace())
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('CustomError');
  });

  it('keeps the stack the worker threw from, so a crash log names the failing frame', async () => {
    const workerStack =
      "TypeError: Cannot read properties of undefined (reading '0')\n" +
      '    at firstCell (/app/src/lib/parser/tables.ts:12:3)';
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message: "Cannot read properties of undefined (reading '0')",
        name: 'TypeError',
        stack: workerStack,
      },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(false, [makeFile('bad.html')], makeSettings(), makeWorkspace())
      .catch((e: unknown) => e);

    expect((err as Error).stack).toBe(workerStack);
  });

  it('keeps the worker stack on the parser-crash fallback when the message is empty', async () => {
    const workerStack =
      'TypeError\n    at firstCell (/app/src/lib/parser/tables.ts:12:3)';
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: { message: '', name: 'TypeError', stack: workerStack },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = (await useCase
      .execute(false, [makeFile('bad.html')], makeSettings(), makeWorkspace())
      .catch((e: unknown) => e)) as Error & { code?: string };

    expect(err.code).toBe('PARSER_CRASH');
    expect(err.stack).toBe(workerStack);
  });

  it('keeps a filesystem error recognisable as one after the worker boundary', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message: "ENOENT: no such file or directory, open '/srv/ws/x.html'",
        name: 'Error',
        systemError: { code: 'ENOENT', errno: -2 },
      },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = (await useCase
      .execute(false, [makeFile('x.html')], makeSettings(), makeWorkspace())
      .catch((e: unknown) => e)) as Error & { code?: string; errno?: number };

    expect(err.code).toBe('ENOENT');
    expect(err.errno).toBe(-2);
  });

  it('rebuilds a deck-writing crash with its exit code and Python output', async () => {
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message: 'Something went wrong on our end converting this page.',
        name: 'PythonExitError',
        stack:
          'PythonExitError: x\n    at CardGenerator.run (CardGenerator.ts:91:83)',
        python: { kind: 'unknown', code: 1, rawOutput: "KeyError: 'Front'" },
      },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(
        false,
        [makeFile('lecture.pdf')],
        makeSettings(),
        makeWorkspace()
      )
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PythonExitError);
    expect(err).toMatchObject({
      message: 'Something went wrong on our end converting this page.',
      kind: 'unknown',
      code: 1,
      rawOutput: "KeyError: 'Front'",
      stack:
        'PythonExitError: x\n    at CardGenerator.run (CardGenerator.ts:91:83)',
    });
  });

  it('names the job when a deck-writer crash from the worker becomes the failure reason', async () => {
    const workerCrash = buildPythonExitError({
      code: 1,
      stdout: '',
      stderr: "KeyError: 'Front'",
    });
    mockRunUploadGeneration.mockResolvedValueOnce({
      ok: false,
      error: {
        message: workerCrash.message,
        name: workerCrash.name,
        python: {
          kind: workerCrash.kind,
          code: 1,
          rawOutput: "KeyError: 'Front'",
        },
      },
    });
    const useCase = new GeneratePackagesUseCase();

    const err = await useCase
      .execute(
        false,
        [makeFile('lecture.pdf')],
        makeSettings(),
        makeWorkspace()
      )
      .catch((e: unknown) => e);

    expect(workerCrash.message).not.toMatch(/job ID/);
    expect(jobFailureReasonFromError(err, 'job-abc')).toBe(
      "Something went wrong on our end converting this page. Email support@2anki.net with job ID job-abc and we'll take a look."
    );
  });
});

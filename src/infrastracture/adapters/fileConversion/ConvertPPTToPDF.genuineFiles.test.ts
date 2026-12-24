import { vi, type MockedFunction } from 'vitest';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as childProcess from 'child_process';
import { convertPPTToPDF } from './ConvertPPTToPDF';
import Workspace from '../../../lib/parser/WorkSpace';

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

function makeSucceedingProcess(): childProcess.ChildProcess {
  const proc = new EventEmitter() as childProcess.ChildProcess;
  (proc as unknown as { stdout: EventEmitter; stderr: EventEmitter }).stdout =
    new EventEmitter();
  (proc as unknown as { stdout: EventEmitter; stderr: EventEmitter }).stderr =
    new EventEmitter();
  setImmediate(() => proc.emit('close', 0, null));
  return proc;
}

function fixture(name: string): Buffer {
  return readFileSync(
    path.join(__dirname, '../../../test/fixtures/powerpoint', name)
  );
}

describe('convertPPTToPDF with real PowerPoint files', () => {
  const workspace = { location: '/tmp/test-ws' } as Workspace;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['slides.ppt', 'MS PowerPoint 97'],
    ['slides.pptx', 'Impress MS PowerPoint 2007 XML'],
  ])(
    'starts LibreOffice for %s with the %s import filter',
    async (name, filter) => {
      mockedSpawn.mockReturnValue(makeSucceedingProcess());

      const pdf = await convertPPTToPDF(name, fixture(name), workspace);

      expect(pdf).toEqual(Buffer.from('pdf-bytes'));
      expect(mockedSpawn).toHaveBeenCalledTimes(1);
      expect(mockedSpawn.mock.calls[0][1]).toContain(`--infilter=${filter}`);
    }
  );
});

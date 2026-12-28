import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { vi, type MockInstance } from 'vitest';

import Workspace from './WorkSpace';

describe('Workspace logging', () => {
  let base: string;
  let previousBase: string | undefined;
  let spies: MockInstance[];

  beforeEach(() => {
    previousBase = process.env.WORKSPACE_BASE;
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-logs-'));
    process.env.WORKSPACE_BASE = base;
    spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined)
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env.WORKSPACE_BASE = previousBase;
    fs.rmSync(base, { recursive: true, force: true });
  });

  function everyLoggedLine(): string {
    return spies
      .flatMap((spy) => spy.mock.calls)
      .map((call) => inspect(call))
      .join('\n');
  }

  it('creates the workspace without logging its id, which is the download link', () => {
    const ws = new Workspace(true, 'fs');

    expect(fs.existsSync(ws.location)).toBe(true);
    expect(everyLoggedLine()).not.toContain(ws.id);
  });

  it('refuses a workspace with no deck without logging its id', async () => {
    const ws = new Workspace(true, 'fs');

    await expect(ws.getFirstAPKG()).rejects.toThrow('No APKG file found');
    expect(everyLoggedLine()).not.toContain(ws.id);
  });
});

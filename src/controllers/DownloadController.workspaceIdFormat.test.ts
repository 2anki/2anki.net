import { vi } from 'vitest';
import type { Request, Response } from 'express';
import path from 'path';
import os from 'os';
import fs from 'fs';
import DownloadController from './DownloadController';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

const nonUuidIds = [
  'workspace-with-decks',
  '123e4567-e89b-12d3-a456-42661417400',
  '123e4567-e89b-12d3-a456-4266141740000',
];

function makeService() {
  return {
    isValidKey: () => true,
    getFileStream: vi.fn(),
    getFilename: vi.fn().mockResolvedValue(null),
    isMissingDownloadError: () => false,
  };
}

describe('DownloadController refuses existing folders whose name is not a UUID', () => {
  let workspaceBase: string;
  let originalWorkspaceBase: string | undefined;

  beforeEach(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-id-format-'));
    originalWorkspaceBase = process.env.WORKSPACE_BASE;
    process.env.WORKSPACE_BASE = workspaceBase;
    for (const id of nonUuidIds) {
      fs.mkdirSync(path.join(workspaceBase, id));
      fs.writeFileSync(path.join(workspaceBase, id, 'one.apkg'), 'deck');
    }
  });

  afterEach(() => {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    if (originalWorkspaceBase === undefined) {
      delete process.env.WORKSPACE_BASE;
    } else {
      process.env.WORKSPACE_BASE = originalWorkspaceBase;
    }
  });

  it.each(nonUuidIds)('getLocalFile answers 404 for %s', (id) => {
    const controller = new DownloadController(makeService() as never);
    const req = {
      params: { id, filename: 'one.apkg' },
    } as unknown as Request;
    const res = {
      sendFile: vi.fn(),
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      end: vi.fn(),
    } as unknown as Response;

    controller.getLocalFile(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.sendFile).not.toHaveBeenCalled();
  });

  it.each(nonUuidIds)('getDownloadPage answers 404 for %s', async (id) => {
    const controller = new DownloadController(makeService() as never);
    const req = { params: { id } } as unknown as Request;
    const res = {
      send: vi.fn(),
      status: vi.fn().mockReturnThis(),
      end: vi.fn(),
    } as unknown as Response;

    await controller.getDownloadPage(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).not.toHaveBeenCalled();
  });
});

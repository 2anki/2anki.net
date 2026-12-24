import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { deckWriterEnv } from '../../lib/anki/deckWriterEnv';
import { logToolDuration } from '../../lib/subprocess/logToolDuration';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

import { PythonExitError } from '../../lib/anki/buildPythonExitError';
import { CREATE_DECK_DIR } from '../../lib/constants';
import { FREE_TIER_IMAGE_LIMIT, ImageLimitError } from './ImageLimitError';
import { capFileNameBytes } from '../../lib/getSafeFilename';

export interface OcclusionRect {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  shape?: 'rect' | 'ellipse' | 'polygon';
  points?: { x: number; y: number }[];
  groupId?: string;
}

export interface ImageOcclusionImage {
  imageName: string;
  header: string;
  rects: OcclusionRect[];
  s3Key?: string;
}

export interface CreateImageOcclusionDeckInput {
  deckName: string;
  mode: 'hide_all' | 'hide_one';
  images: ImageOcclusionImage[];
  imageFiles: { name: string; path: string }[];
  isPaying: boolean;
  ownerId: number | null;
  requestId?: string;
}

// The client names the S3 object to read, so a key is honoured only inside
// the caller's own draft folder. Without this, any key in the bucket, another
// user's upload included, could be pulled into a deck the caller downloads.
function assertOwnDraftKey(key: string, ownerId: number | null): void {
  const prefix = `io-drafts/${ownerId}/`;
  if (
    ownerId == null ||
    !key.startsWith(prefix) ||
    key.slice(prefix.length).includes('/') ||
    key.includes('..')
  ) {
    throw new HttpCodedError(
      'This image is not part of your draft.',
      400,
      'invalid_image_key'
    );
  }
}

const UNUSABLE_BASENAMES: ReadonlySet<string> = new Set(['', '.', '..']);

// The image is written into the workspace under its own name, so a name that
// resolves to the workspace or its parent, or carries a NUL, cannot be a file.
function workspaceImageName(name: string): string {
  const basename = path.basename(name);
  if (UNUSABLE_BASENAMES.has(basename) || name.includes('\0')) {
    throw new HttpCodedError(
      "One of these images has a name we can't use as a file name. Rename the image and add it again.",
      400,
      'invalid_image_name'
    );
  }
  return capFileNameBytes(basename);
}

const DECK_BUILDER_FAILED_MESSAGE =
  'Something broke on our end building this deck. Try again — if it keeps failing, email support@2anki.net.';

// The builder's output names the user's images, so it rides on a
// PythonExitError: the response never carries it, and logs get only a
// redacted tail.
function deckBuilderError(
  code: number | null,
  rawOutput: string
): PythonExitError {
  return new PythonExitError(DECK_BUILDER_FAILED_MESSAGE, {
    kind: 'unknown',
    rawOutput,
    code,
  });
}

function isMissingObject(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'NoSuchKey' || name === 'NotFound';
}

function findPython(): string {
  const envOverride = process.env.PYTHON ?? process.env.ANKI_PYTHON;
  if (envOverride) {
    return envOverride;
  }

  const venvPython = path.join(CREATE_DECK_DIR, 'venv', 'bin', 'python3');
  if (fs.existsSync(venvPython)) {
    return venvPython;
  }

  if (process.platform === 'win32') {
    const localPython = path.join(
      homedir(),
      'AppData',
      'Local',
      'Programs',
      'Python',
      'Python38',
      'python.exe'
    );
    if (fs.existsSync(localPython)) return localPython;
    for (const cmd of ['py', 'python', 'python3']) {
      try {
        execFileSync(cmd, ['--version'], { stdio: 'ignore' });
        return cmd;
      } catch {
        // continue
      }
    }
  }

  for (const p of [
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ]) {
    if (fs.existsSync(p)) return p;
  }

  return 'python3';
}

const IO_SCRIPT_PATH = path.join(CREATE_DECK_DIR, 'create_io_deck.py');

export class CreateImageOcclusionDeckUseCase {
  async execute(input: CreateImageOcclusionDeckInput): Promise<string> {
    if (!input.isPaying && input.images.length > FREE_TIER_IMAGE_LIMIT) {
      throw new ImageLimitError(FREE_TIER_IMAGE_LIMIT);
    }

    if (input.images.every((img) => img.rects.length === 0)) {
      throw new HttpCodedError(
        'Draw at least one box over the part of the image to hide, then create the deck.',
        400,
        'no_occlusion_boxes'
      );
    }

    for (const img of input.images) {
      if (img.s3Key != null) assertOwnDraftKey(img.s3Key, input.ownerId);
    }
    const imageFiles = input.imageFiles.map((imageFile) => ({
      name: workspaceImageName(imageFile.name),
      path: imageFile.path,
    }));
    const images = input.images.map((img) => ({
      ...img,
      imageName: workspaceImageName(img.imageName),
    }));

    const workspaceDir = path.join(os.tmpdir(), `io-${randomUUID()}`);
    fs.mkdirSync(workspaceDir, { recursive: true });

    try {
      for (const imageFile of imageFiles) {
        fs.copyFileSync(
          imageFile.path,
          path.join(workspaceDir, imageFile.name)
        );
      }

      const imagesWithS3 = images.filter((img) => img.s3Key != null);
      if (imagesWithS3.length > 0) {
        const StorageHandler = (
          await import('../../lib/storage/StorageHandler')
        ).default;
        const storage = new StorageHandler();
        for (const img of imagesWithS3) {
          const dest = path.join(workspaceDir, img.imageName);
          if (!fs.existsSync(dest)) {
            const s3Obj = await storage
              .getFileContents(img.s3Key as string)
              .catch((error: unknown) => {
                if (isMissingObject(error)) {
                  throw new HttpCodedError(
                    'An image in this draft is no longer available. Upload it again.',
                    404,
                    'image_missing'
                  );
                }
                throw error;
              });
            if (s3Obj.Body != null) {
              fs.writeFileSync(dest, s3Obj.Body as Buffer);
            }
          }
        }
      }

      const deckInfo = {
        deckName: input.deckName,
        mode: input.mode,
        images,
        freeExport: !input.isPaying,
      };

      fs.writeFileSync(
        path.join(workspaceDir, 'deck_info.json'),
        JSON.stringify(deckInfo),
        'utf-8'
      );

      const apkgPath = await this.runPythonBridge(
        workspaceDir,
        input.requestId
      );
      return apkgPath;
    } catch (err) {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
      throw err;
    }
  }

  private runPythonBridge(
    workspaceDir: string,
    requestId: string | undefined
  ): Promise<string> {
    const python = findPython();
    return new Promise((resolve, reject) => {
      const proc = spawn(python, [IO_SCRIPT_PATH, workspaceDir], {
        cwd: workspaceDir,
        env: deckWriterEnv(requestId),
      });
      logToolDuration(proc, 'python_occlusion');

      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];

      proc.stdout.on('data', (chunk) => stdoutChunks.push(chunk.toString()));
      proc.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString()));

      proc.on('error', reject);

      proc.on('close', (code) => {
        const output = stdoutChunks.join('').trim();
        if (code !== 0) {
          return reject(
            deckBuilderError(code, stderrChunks.join('').trim() || output)
          );
        }
        const lastLine = output.split('\n').pop() ?? '';
        if (!lastLine.endsWith('.apkg')) {
          return reject(deckBuilderError(code, output));
        }
        resolve(lastLine);
      });
    });
  }
}

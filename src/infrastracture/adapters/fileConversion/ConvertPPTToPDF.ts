import Workspace from '../../../lib/parser/WorkSpace';
import path from 'path';
import { pathToFileURL } from 'node:url';
import fs from 'fs/promises';
import { spawn } from 'child_process';
import { getRandomUUID } from '../../../shared/helpers/getRandomUUID';
import { createWorkerTerminationError } from '../../../lib/workerTermination';
import { killTreeOnTimeout } from '../../../lib/subprocess/killOnTimeout';
import { logToolDuration } from '../../../lib/subprocess/logToolDuration';
import { walkZipDirectory } from '../../../lib/zip/walkZipDirectory';
import { capFileNameBytes } from '../../../lib/getSafeFilename';

// A deploy's graceful shutdown reaches LibreOffice through pm2's tree kill, so
// it dies with SIGINT/SIGTERM mid-conversion. That is a restart, not a bad file:
// report it as an interrupted conversion so the upload answers 503 and the
// client retries. SIGKILL stays a failure (the OOM killer uses it).
const RESTART_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set([
  'SIGINT',
  'SIGTERM',
]);

// Uploaded slides can link images and objects to any URL or local path, and
// LibreOffice fetches them while it renders: a linked picture made the server
// GET a loopback address and embed a local file in the PDF. This profile
// setting blocks linked pictures in the PowerPoint import filters for a
// document outside LibreOffice's trusted locations, which an upload never is.
// Other filters (OpenDocument) still fetch with it set, which is why the input
// filter is pinned below. Embedded media still renders.
const LINK_BLOCKING_PROFILE_SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
</oor:items>
`;

async function writeLinkBlockingProfile(profileDir: string): Promise<void> {
  const userDir = path.join(profileDir, 'user');
  await fs.mkdir(userDir, { recursive: true });
  await fs.writeFile(
    path.join(userDir, 'registrymodifications.xcu'),
    LINK_BLOCKING_PROFILE_SETTINGS,
    'utf8'
  );
}

// LibreOffice picks its import filter from the bytes, not the name, so an
// HTML or OpenDocument file renamed to .pptx would load through a filter that
// fetches what it references. Only real PowerPoint bytes are converted, and
// the filter is named so content sniffing never chooses another one.
const OLE2_MAGIC = Buffer.from([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PRESENTATION_PART = 'ppt/presentation.xml';
const BINARY_POWERPOINT_FILTER = 'MS PowerPoint 97';
const OOXML_POWERPOINT_FILTER = 'Impress MS PowerPoint 2007 XML';
const NOT_A_POWERPOINT_FILE = 'NotAPowerPointFileError';

export class NotAPowerPointFileError extends Error {
  constructor() {
    super(
      "This file isn't a PowerPoint presentation. Export it as .pptx from PowerPoint, Keynote, or Google Slides, then upload it again."
    );
    this.name = NOT_A_POWERPOINT_FILE;
  }
}

function hasPresentationPart(bytes: Buffer): boolean {
  const walk = walkZipDirectory(bytes, (entry) =>
    entry.name === PRESENTATION_PART ? 'stop' : 'continue'
  );
  return walk === 'stopped';
}

function powerPointInputFilter(bytes: Buffer): string | null {
  if (bytes.subarray(0, OLE2_MAGIC.length).equals(OLE2_MAGIC)) {
    return BINARY_POWERPOINT_FILTER;
  }
  if (
    bytes.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC) &&
    hasPresentationPart(bytes)
  ) {
    return OOXML_POWERPOINT_FILTER;
  }
  return null;
}

export function convertPPTToPDF(
  name: string,
  contents: Buffer | Uint8Array | string,
  workspace: Workspace
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const sofficeBin =
      process.platform === 'darwin'
        ? '/Applications/LibreOffice.app/Contents/MacOS/soffice'
        : '/usr/bin/soffice';

    const normalizedName = capFileNameBytes(path.basename(name));
    const tempFile = path.join(workspace.location, normalizedName);
    // Each run gets its own LibreOffice profile: concurrent conversions
    // sharing the default profile collide on its lock and abort (exit 251).
    const profileDir = path.join(
      workspace.location,
      `soffice-profile-${getRandomUUID()}`
    );

    const bytes = Buffer.from(contents as Buffer);
    const inputFilter = powerPointInputFilter(bytes);
    if (inputFilter == null) {
      reject(new NotAPowerPointFileError());
      return;
    }

    fs.writeFile(tempFile, bytes)
      .then(() => writeLinkBlockingProfile(profileDir))
      .then(() => {
        const pdfFile = path.join(
          workspace.location,
          path.basename(normalizedName, path.extname(normalizedName)) + '.pdf'
        );

        const sofficeProcess = spawn(
          sofficeBin,
          [
            `-env:UserInstallation=${pathToFileURL(profileDir)}`,
            `--infilter=${inputFilter}`,
            '--headless',
            '--norestore',
            '--convert-to',
            'pdf',
            '--outdir',
            workspace.location,
            tempFile,
          ],
          {
            cwd: workspace.location,
          }
        );
        killTreeOnTimeout(sofficeProcess, 'soffice');
        logToolDuration(sofficeProcess, 'soffice');

        let stdout = '';
        let stderr = '';

        sofficeProcess.stdout.on('data', (data) => {
          stdout += data;
        });

        sofficeProcess.stderr.on('data', (data) => {
          stderr += data;
        });

        sofficeProcess.on('close', async (code, signal) => {
          if (code === null && signal != null && RESTART_SIGNALS.has(signal)) {
            console.info('[convertPPTToPDF] interrupted by', signal);
            reject(createWorkerTerminationError());
            return;
          }
          try {
            await fs.writeFile(
              path.join(workspace.location, 'stdout.log'),
              stdout
            );
            await fs.writeFile(
              path.join(workspace.location, 'stderr.log'),
              stderr
            );
            if (code !== 0) {
              const trimmedStderr = stderr.trim();
              const detail = trimmedStderr || stdout.trim() || '(no output)';
              await fs.writeFile(
                path.join(workspace.location, 'error.log'),
                `Conversion failed with code ${code}`
              );
              console.error(
                `PPT to PDF conversion failed with exit code ${code}:`,
                detail
              );
              reject(
                new Error(`Conversion failed with code ${code}: ${detail}`)
              );
              return;
            }
            resolve(await fs.readFile(pdfFile));
          } catch (err) {
            const detail = stderr.trim() || stdout.trim() || '(no output)';
            console.error(
              'PPT to PDF conversion produced no PDF output:',
              detail,
              err
            );
            reject(new Error(`Conversion produced no PDF output: ${detail}`));
          }
        });
      })
      .catch((err) => reject(new Error(err.message || 'File write failed')));
  });
}

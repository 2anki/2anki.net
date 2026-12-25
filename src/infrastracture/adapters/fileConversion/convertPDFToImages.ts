import { writeFile, mkdir } from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import Workspace from '../../../lib/parser/WorkSpace';
import { getPageCount } from '../../../lib/pdf/getPageCount';
import { convertPage } from '../../../lib/pdf/convertPage';
import {
  combineIntoHTML,
  type PageImageCardMode,
} from '../../../lib/pdf/combineIntoHTML';
import CardOption from '../../../lib/parser/Settings/CardOption';
import { capFileNameBytes } from '../../../lib/getSafeFilename';

interface ConvertPDFToImagesInput {
  workspace: Workspace;
  noLimits: boolean;
  contents?: Buffer | Uint8Array | string;
  name?: string;
  settings?: CardOption;
  pageMode?: PageImageCardMode;
  credential?: string;
}

export const PDF_FREE_MAX_PAGES = 100;

export const PDF_EXCEEDS_MAX_PAGE_LIMIT = `This file has more than ${PDF_FREE_MAX_PAGES} pages, over the limit without a plan. Split it into parts of ${PDF_FREE_MAX_PAGES} pages or fewer and convert each one, or choose a plan to convert it in one go.`;

export async function convertPDFToImages(
  input: ConvertPDFToImagesInput
): Promise<string> {
  // Skip PDF processing if the option is disabled
  if (input.settings?.processPDFs === false) {
    return '';
  }
  const { imagePaths, title } = await renderPdfPageImages(input);
  return combineIntoHTML(
    imagePaths,
    title,
    input.workspace.location,
    input.pageMode
  );
}

export async function renderPdfPageImages(
  input: ConvertPDFToImagesInput
): Promise<{ imagePaths: string[]; title: string }> {
  const { contents, workspace, noLimits, name, credential } = input;
  const fileName = name
    ? path.basename(name).replace(/\.pptx?$/i, '.pdf')
    : 'Default.pdf';

  const callDir = path.join(workspace.location, `pdf-${crypto.randomUUID()}`);
  await mkdir(callDir, { recursive: true });
  const pdfPath = path.join(callDir, capFileNameBytes(fileName));

  await writeFile(pdfPath, Buffer.from(contents as Buffer));

  const pageCount = await getPageCount(pdfPath, credential);
  const title = fileName;
  if (!noLimits && pageCount > PDF_FREE_MAX_PAGES) {
    throw new Error(PDF_EXCEEDS_MAX_PAGE_LIMIT);
  }

  const imagePaths = await renderPagesInOrder(pageCount, (pageNumber) =>
    convertPage(pdfPath, pageNumber, pageCount, credential)
  );

  return { imagePaths, title };
}

const PDF_RENDER_CONCURRENCY = Math.min(4, Math.max(1, os.cpus().length));

async function renderPagesInOrder(
  pageCount: number,
  renderPage: (pageNumber: number) => Promise<string>
): Promise<string[]> {
  const imagePaths: string[] = Array.from({ length: pageCount });
  let nextPageNumber = 1;
  let failure: { error: unknown } | undefined;

  const renderUntilDoneOrFailed = async (): Promise<void> => {
    while (failure == null && nextPageNumber <= pageCount) {
      const pageNumber = nextPageNumber;
      nextPageNumber += 1;
      try {
        imagePaths[pageNumber - 1] = await renderPage(pageNumber);
      } catch (error) {
        failure ??= { error };
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(PDF_RENDER_CONCURRENCY, pageCount) },
      renderUntilDoneOrFailed
    )
  );
  if (failure != null) {
    throw failure.error;
  }
  return imagePaths;
}

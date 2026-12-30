import pdfParse from 'pdf-parse';

export interface PdfPage {
  text: string;
  imagePaintCount: number;
  // Read from the page box and rotation (isLandscapePage). The heading
  // synthesizer applies its slide bullet rules only when every page is
  // landscape.
  landscape?: boolean;
}

export interface PdfExtractionResult {
  pages: PdfPage[];
  pageCount: number;
  avgCharsPerPage: number;
  isDrmLocked: boolean;
  needsCredential: boolean;
  coloredTextPageCount: number;
}

const DRM_CHARS_PER_PAGE_THRESHOLD = 10;
const PDFJS_BUILD = 'v1.10.100';

const RASTER_IMAGE_OPS = [
  'paintImageXObject',
  'paintJpegXObject',
  'paintInlineImageXObject',
  'paintInlineImageXObjectGroup',
  'paintImageXObjectRepeat',
];

// pdf.js normalizes every fill-colour operator (`g` gray, `k` CMYK, `cs`/`sc`
// colour space) into setFillRGBColor with 0-255 components before the operator
// list is produced, so tracking this one op is enough to see all text colour.
const FILL_RGB_OP = 'setFillRGBColor';
const SET_FONT_OP = 'setFont';
const TEXT_SHOW_OPS = [
  'showText',
  'showSpacedText',
  'nextLineShowText',
  'nextLineSetSpacingShowText',
];

// `q`/`Q` and a Form XObject's begin/end save and restore the whole graphics
// state, including the fill colour. A highlight box or table shading drawn
// inside q…Q leaves the fill red only until the matching restore, so the fill
// state has to be a stack — not a single flag — or black text after the box
// reads as coloured (the false-notice bug reviewers caught).
const GSTATE_SAVE_OPS = ['save', 'paintFormXObjectBegin'];
const GSTATE_RESTORE_OPS = ['restore', 'paintFormXObjectEnd'];

// A grayscale fill (r≈g≈b: black, gray, white) renders as the card's default
// colour, so only a fill with real hue is colour a learner would miss. 24/255
// keeps rounding noise and near-neutral tints from firing a false notice.
const CHROMATIC_MIN_SPREAD = 24;

interface PdfJsOps {
  [opName: string]: number;
}

// pdf.js v1.10 VerbosityLevel: ERRORS = 0, WARNINGS = 1, INFOS = 5.
const PDFJS_VERBOSITY_ERRORS = 0;

interface PdfJsGlobalSettings {
  disableFontFace?: boolean;
  verbosity?: number;
}

type PdfJsGetDocument = (src: unknown) => unknown;

interface PdfJsModule {
  OPS?: PdfJsOps;
  getDocument?: PdfJsGetDocument;
  // pdf.js reads font settings from `globalScope.PDFJS`, re-exported here.
  PDFJS?: PdfJsGlobalSettings;
  disableFontFace?: boolean;
}

interface NodeImageStubLike {
  onload: (() => void) | null;
  onerror: (() => void) | null;
  src: string;
}

// pdf.js (v1.10) assumes a browser DOM. With no worker, its loopback transport
// reaches for two browser globals that don't exist in Node, throwing on every
// page that uses them — harmless to extraction, but it floods the error log:
//   - FontLoader binds web fonts via the `document` global. Fixed by setting
//     `disableFontFace` on the real settings object (`globalScope.PDFJS`), NOT
//     the top-level module — `getDefaultSetting` only reads the former.
//   - JPEG XObjects default to `nativeImageDecoderSupport: 'decode'`, which
//     decodes on a `document` canvas and logs "Unable to decode image" per
//     JPEG. pdf-parse calls `getDocument(buffer)` on the module we load here,
//     so `withJpegDisplayDecoding` wraps it to request `'display'`: the worker
//     hands the JPEG over undecoded and `loadJpegStream` resolves it through a
//     no-op `Image` stub (we never render, so the bytes are unused).
function installNodeImageGlobalShim(): void {
  if (typeof (globalThis as { Image?: unknown }).Image !== 'undefined') return;

  class NodeImageStub implements NodeImageStubLike {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private currentSrc = '';

    get src(): string {
      return this.currentSrc;
    }

    set src(value: string) {
      this.currentSrc = value;
      const handler = this.onload;
      if (typeof handler === 'function') {
        queueMicrotask(handler);
      }
    }
  }

  (globalThis as { Image?: unknown }).Image = NodeImageStub;
}

installNodeImageGlobalShim();

const JPEG_DISPLAY_WRAPPED = Symbol('jpegDisplayDecoding');

// pdf-parse calls getDocument with the bytes alone and drops any password
// option, so a password rides on the bytes themselves and the wrapper hands
// it to pdf.js, which reads it from the document params.
const PDF_PASSWORD = Symbol('pdfPassword');

function passwordOf(src: unknown): string | undefined {
  if (src == null || typeof src !== 'object') return undefined;
  const password = (src as { [PDF_PASSWORD]?: unknown })[PDF_PASSWORD];
  return typeof password === 'string' ? password : undefined;
}

function toDocumentParams(src: unknown): Record<string, unknown> {
  if (typeof src === 'string') return { url: src };
  if (src instanceof Uint8Array || src instanceof ArrayBuffer) {
    return { data: src };
  }
  return src as Record<string, unknown>;
}

export function withJpegDisplayDecoding(
  getDocument: PdfJsGetDocument
): PdfJsGetDocument {
  if (JPEG_DISPLAY_WRAPPED in getDocument) return getDocument;
  const wrapped = (src: unknown) => {
    const params = toDocumentParams(src);
    const password = passwordOf(src);
    return getDocument({
      ...params,
      ...(password == null ? {} : { password }),
      nativeImageDecoderSupport: 'display',
    });
  };
  return Object.assign(wrapped, { [JPEG_DISPLAY_WRAPPED]: true });
}

function loadPdfJs(): PdfJsModule | null {
  try {
    const pdfjs = require(
      `pdf-parse/lib/pdf.js/${PDFJS_BUILD}/build/pdf.js`
    ) as PdfJsModule;
    const settings: PdfJsGlobalSettings = pdfjs.PDFJS ?? pdfjs;
    settings.disableFontFace = true;
    // The main thread's half of silencing pdf.js warnings; the worker's half,
    // where nearly all of them are printed, is configureWorkerVerbosity.
    settings.verbosity = PDFJS_VERBOSITY_ERRORS;
    if (pdfjs.getDocument != null) {
      pdfjs.getDocument = withJpegDisplayDecoding(pdfjs.getDocument);
    }
    return pdfjs;
  } catch {
    return null;
  }
}

interface PdfJsWorkerMessageHandler {
  on(action: string, handler: (data: { verbosity: number }) => void): void;
}

interface PdfJsWorkerModule {
  WorkerMessageHandler?: {
    setup(handler: PdfJsWorkerMessageHandler, port: null): void;
  };
}

let workerVerbosityConfigured = false;

// In Node pdf.js runs its worker in-process from a second bundle with its own
// copy of the verbosity setting, which `settings.verbosity` does not reach: a
// real worker gets it in a `configure` message, the fake worker never does.
// Every font, image and annotation warning is printed there, once per glyph
// for a font that overflows the private use area. Send that bundle the same
// `configure` message a real worker gets; Node caches the module, so the fake
// worker pdf-parse starts is the one configured here.
function configureWorkerVerbosity(): void {
  if (workerVerbosityConfigured) return;
  workerVerbosityConfigured = true;
  try {
    const worker = require(
      `pdf-parse/lib/pdf.js/${PDFJS_BUILD}/build/pdf.worker.js`
    ) as PdfJsWorkerModule;
    worker.WorkerMessageHandler?.setup(
      {
        on(action, handler) {
          if (action === 'configure') {
            handler({ verbosity: PDFJS_VERBOSITY_ERRORS });
          }
        },
      },
      null
    );
  } catch (error) {
    console.warn('[extractPdfText] worker verbosity not configured', {
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

interface PdfOperatorList {
  fnArray: number[];
  argsArray: unknown[];
}

export interface PdfJsTransport {
  messageHandler?: {
    sendWithPromise(action: 'Cleanup', data: null): Promise<unknown>;
  };
  commonObjs?: { objs?: Record<string, unknown>; clear(): void };
  fontLoader?: { clear(): void };
}

interface PdfJsPageProxy {
  getTextContent(options: {
    normalizeWhitespace: boolean;
    disableCombineTextItems: boolean;
  }): Promise<{ items: Array<{ str: string; transform: number[] }> }>;
  getOperatorList(): Promise<PdfOperatorList>;
  cleanup(): void;
  view?: number[];
  rotate?: number;
  transport?: PdfJsTransport;
}

// pdf.js keeps every font it parses, and the glyph outlines it builds from
// it, until the document closes. A PDF that embeds fresh font subsets on every
// page (merged decks, OCR'd scans) grows the heap with each page until the
// conversion runs out of memory. Once this many fonts loaded since the last
// drop go unused on the current page, the font cache is dropped; a font used
// again is parsed again. Fonts every page uses are never idle, so they are
// not dropped and parsed over and over.
export const MAX_RETAINED_PDF_FONTS = 100;

// Dropping the cache waits on every font pdf.js has in flight. Past this the
// extraction stops waiting and keeps every font, as it did before.
export const FONT_RELEASE_TIMEOUT_MS = 5_000;

// Without a worker, pdf.js talks to itself on promises alone, and its font
// loader hands each font over in a setTimeout. Those timers never get a turn
// while pages keep parsing, so every font stays queued until the last page.
function letFontLoaderTimersRun(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function answersWithin(
  pending: Promise<unknown>,
  timeoutMs: number
): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    pending.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      }
    );
  });
}

export async function releaseDocumentFonts(
  transport: PdfJsTransport | undefined,
  timeoutMs: number = FONT_RELEASE_TIMEOUT_MS
): Promise<boolean> {
  try {
    if (transport?.messageHandler == null || transport.commonObjs == null) {
      return false;
    }
    const cleanup = transport.messageHandler.sendWithPromise('Cleanup', null);
    if (!(await answersWithin(cleanup, timeoutMs))) {
      return false;
    }
    transport.commonObjs.clear();
    transport.fontLoader?.clear();
    return true;
  } catch {
    return false;
  }
}

// Layout signals logged with every extraction so a later change can tell
// lecture slides (landscape pages, no front/back rhythm) from PDFs of
// pre-made cards (page 1 a short question, page 2 a longer answer) before
// the image fallback stops pairing pages for everyone. Each page also carries
// its own landscape flag, which the heading synthesizer reads.
export function isLandscapePage(
  view: number[] | undefined,
  rotate: number | undefined
): boolean {
  if (view == null || view.length < 4) return false;
  const width = Math.abs(view[2] - view[0]);
  const height = Math.abs(view[3] - view[1]);
  const quarterTurned = ((rotate ?? 0) / 90) % 2 !== 0;
  return quarterTurned ? height > width : width > height;
}

export function frontShorterPairShare(pages: PdfPage[]): number | null {
  let pairs = 0;
  let frontShorter = 0;
  for (let i = 0; i + 1 < pages.length; i += 2) {
    const front = pages[i].text.trim().length;
    const back = pages[i + 1].text.trim().length;
    if (front === 0 && back === 0) continue;
    pairs += 1;
    if (front < back) frontShorter += 1;
  }
  return pairs === 0 ? null : frontShorter / pairs;
}

function resolveRasterImageOpcodes(): Set<number> {
  const opcodes = new Set<number>();
  const ops = loadPdfJs()?.OPS;
  if (ops == null) return opcodes;
  for (const name of RASTER_IMAGE_OPS) {
    const code = ops[name];
    if (typeof code === 'number') opcodes.add(code);
  }
  return opcodes;
}

interface ColorTextOpcodes {
  fillRgb: number | null;
  textShow: Set<number>;
  gstateSave: Set<number>;
  gstateRestore: Set<number>;
}

function resolveOpcodeSet(ops: PdfJsOps, names: string[]): Set<number> {
  const set = new Set<number>();
  for (const name of names) {
    const code = ops[name];
    if (typeof code === 'number') set.add(code);
  }
  return set;
}

function resolveColorTextOpcodes(): ColorTextOpcodes {
  const ops = loadPdfJs()?.OPS;
  if (ops == null) {
    return {
      fillRgb: null,
      textShow: new Set(),
      gstateSave: new Set(),
      gstateRestore: new Set(),
    };
  }
  const fillRgbCode = ops[FILL_RGB_OP];
  return {
    fillRgb: typeof fillRgbCode === 'number' ? fillRgbCode : null,
    textShow: resolveOpcodeSet(ops, TEXT_SHOW_OPS),
    gstateSave: resolveOpcodeSet(ops, GSTATE_SAVE_OPS),
    gstateRestore: resolveOpcodeSet(ops, GSTATE_RESTORE_OPS),
  };
}

function resolveSetFontOpcode(): number | null {
  const code = loadPdfJs()?.OPS?.[SET_FONT_OP];
  return typeof code === 'number' ? code : null;
}

const RASTER_IMAGE_OPCODES = resolveRasterImageOpcodes();
const COLOR_TEXT_OPCODES = resolveColorTextOpcodes();
const SET_FONT_OPCODE = resolveSetFontOpcode();

// pdf.js inlines a page's form XObjects into its operator list, so a font set
// inside a form shows here too. A font set only inside a Type3 glyph does not:
// it is never counted, and a release that drops it runs after the page's text
// is read, so the next page that needs it parses it again.
function fontNamesSetOn(operatorList: PdfOperatorList | null): Set<string> {
  const names = new Set<string>();
  if (operatorList == null || SET_FONT_OPCODE == null) return names;
  for (let i = 0; i < operatorList.fnArray.length; i++) {
    if (operatorList.fnArray[i] !== SET_FONT_OPCODE) continue;
    const args = operatorList.argsArray[i];
    const name = Array.isArray(args) ? args[0] : undefined;
    if (typeof name === 'string') names.add(name);
  }
  return names;
}

export function isChromaticRgb(args: unknown): boolean {
  if (args == null || typeof args !== 'object') return false;
  const rgb = args as Record<number, unknown>;
  const r = rgb[0];
  const g = rgb[1];
  const b = rgb[2];
  if (typeof r !== 'number' || typeof g !== 'number' || typeof b !== 'number') {
    return false;
  }
  return Math.max(r, g, b) - Math.min(r, g, b) > CHROMATIC_MIN_SPREAD;
}

async function getOperatorListSafe(
  page: PdfJsPageProxy
): Promise<PdfOperatorList | null> {
  try {
    return await page.getOperatorList();
  } catch {
    return null;
  }
}

function extractPageText(textContent: {
  items: Array<{ str: string; transform: number[] }>;
}): string {
  let lastY: number | undefined;
  let text = '';
  for (const item of textContent.items) {
    if (lastY === item.transform[5] || lastY == null) {
      text += item.str;
    } else {
      text += '\n' + item.str;
    }
    lastY = item.transform[5];
  }
  return text;
}

function countImagePaintOps(operatorList: PdfOperatorList | null): number {
  if (operatorList == null || RASTER_IMAGE_OPCODES.size === 0) return 0;
  return operatorList.fnArray.filter((code) => RASTER_IMAGE_OPCODES.has(code))
    .length;
}

// A text run only loses visible colour when a chromatic fill is active at the
// moment it is painted, so track the fill state and look at it on each
// text-show op. Fills applied to vector graphics never reach a text-show op, so
// a page of black text over coloured shapes does not count.
function pageHasColoredText(operatorList: PdfOperatorList | null): boolean {
  const { fillRgb, textShow, gstateSave, gstateRestore } = COLOR_TEXT_OPCODES;
  if (operatorList == null || fillRgb == null || textShow.size === 0) {
    return false;
  }
  let chromatic = false;
  const savedChromatic: boolean[] = [];
  for (let i = 0; i < operatorList.fnArray.length; i++) {
    const code = operatorList.fnArray[i];
    if (code === fillRgb) {
      chromatic = isChromaticRgb(operatorList.argsArray[i]);
    } else if (gstateSave.has(code)) {
      savedChromatic.push(chromatic);
    } else if (gstateRestore.has(code)) {
      const restored = savedChromatic.pop();
      if (restored !== undefined) chromatic = restored;
    } else if (chromatic && textShow.has(code)) {
      return true;
    }
  }
  return false;
}

type PageLayout = Omit<PdfPage, 'text'>;

function splitIntoPages(
  fullText: string,
  pageCount: number,
  layoutAt: (index: number) => PageLayout
): PdfPage[] {
  if (!fullText.trim()) {
    return Array.from({ length: pageCount }, (_, i) => ({
      text: '',
      ...layoutAt(i),
    }));
  }

  const chunks = fullText.split(/\f/).map((chunk) => chunk.trim());

  if (chunks.length >= pageCount) {
    return chunks
      .slice(0, pageCount)
      .map((text, i) => ({ text, ...layoutAt(i) }));
  }

  const lines = fullText.split(/\n/);
  const linesPerPage = Math.ceil(lines.length / pageCount);
  return Array.from({ length: pageCount }, (_, i) => ({
    text: lines
      .slice(i * linesPerPage, (i + 1) * linesPerPage)
      .join('\n')
      .trim(),
    ...layoutAt(i),
  }));
}

function isPasswordException(error: unknown): boolean {
  return error instanceof Error && error.name === 'PasswordException';
}

export interface ExtractPdfTextOptions {
  credential?: string;
  // Parse at most this many leading pages. The AI preview only needs the first
  // few, so a huge PDF is never fully parsed for a short sample. 0/undefined =
  // all pages (the default for the full conversion path).
  maxPages?: number;
}

export async function extractPdfText(
  buffer: Buffer,
  opts: ExtractPdfTextOptions = {}
): Promise<PdfExtractionResult> {
  const { credential, maxPages } = opts;
  const t0 = Date.now();
  configureWorkerVerbosity();

  const imageCounts: number[] = [];
  const coloredTextFlags: boolean[] = [];
  const landscapeFlags: boolean[] = [];
  const fontsLoadedSinceRelease = new Set<string>();
  let fontCacheReleases = 0;
  let fontReleaseFailed = false;

  const pagerender = async (pageData: PdfJsPageProxy): Promise<string> => {
    const textContent = await pageData.getTextContent({
      normalizeWhitespace: false,
      disableCombineTextItems: false,
    });
    const operatorList = await getOperatorListSafe(pageData);
    imageCounts.push(countImagePaintOps(operatorList));
    coloredTextFlags.push(pageHasColoredText(operatorList));
    landscapeFlags.push(isLandscapePage(pageData.view, pageData.rotate));
    const pageFonts = fontNamesSetOn(operatorList);
    pageData.cleanup();
    const loadedBefore = fontsLoadedSinceRelease.size;
    for (const name of pageFonts) fontsLoadedSinceRelease.add(name);
    if (fontsLoadedSinceRelease.size > loadedBefore) {
      await letFontLoaderTimersRun();
    }
    const unusedOnThisPage = fontsLoadedSinceRelease.size - pageFonts.size;
    if (!fontReleaseFailed && unusedOnThisPage >= MAX_RETAINED_PDF_FONTS) {
      if (await releaseDocumentFonts(pageData.transport)) {
        fontsLoadedSinceRelease.clear();
        fontCacheReleases += 1;
      } else {
        fontReleaseFailed = true;
      }
    }
    return extractPageText(textContent) + '\f';
  };
  const layoutAt = (index: number): PageLayout => ({
    imagePaintCount: imageCounts[index] ?? 0,
    landscape: landscapeFlags[index] ?? false,
  });

  const maxOption = maxPages != null && maxPages > 0 ? { max: maxPages } : {};
  const options = {
    pagerender,
    version: PDFJS_BUILD,
    ...maxOption,
  } as Parameters<typeof pdfParse>[1];

  // pdf.js 1.10 reads a PDF's objects from the start of the ArrayBuffer behind
  // its input, and clones a Buffer with `new Buffer(value)`, which puts a PDF
  // under 4 KB into Node's shared pool: a small upload could be parsed from an
  // earlier upload's bytes. Hand it bytes that fill their own ArrayBuffer: any
  // view into a larger ArrayBuffer is copied, whatever its size or offset (a
  // check on size or offset alone reopens the leak). If pdf-parse moves to a
  // pdf.js that transfers its input, the no-copy branch would empty the
  // caller's Buffer, which the page-image fallback reads again.
  const ownsItsMemory =
    buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength;
  const pdfBytes = ownsItsMemory
    ? new Uint8Array(buffer.buffer)
    : new Uint8Array(buffer);
  if (credential != null) {
    Object.defineProperty(pdfBytes, PDF_PASSWORD, { value: credential });
  }

  let result;
  try {
    // pdf-parse's types say Buffer, but it only forwards the bytes to pdf.js.
    result = await pdfParse(pdfBytes as Buffer, options);
  } catch (error) {
    if (isPasswordException(error)) {
      console.info('[extractPdfText] password-protected PDF detected', {
        credentialProvided: credential != null,
        durationMs: Date.now() - t0,
      });
      return {
        pages: [],
        pageCount: 0,
        avgCharsPerPage: 0,
        isDrmLocked: false,
        needsCredential: true,
        coloredTextPageCount: 0,
      };
    }
    throw error;
  }

  const pageCount = result.numpages;
  // When `max` caps parsing, only the leading pages were rendered, so the text
  // and the per-page metadata cover just those. Split and average over the
  // pages actually parsed (the render count), not the document's full length,
  // or the leading pages' text gets spread thin across all pages.
  const parsedPageCount =
    maxPages != null && maxPages > 0
      ? Math.min(pageCount, imageCounts.length)
      : pageCount;
  const totalChars = result.text.length;
  const avgCharsPerPage =
    parsedPageCount > 0 ? totalChars / parsedPageCount : 0;
  const isDrmLocked = avgCharsPerPage < DRM_CHARS_PER_PAGE_THRESHOLD;
  const pages = isDrmLocked
    ? Array.from({ length: parsedPageCount }, (_, i) => ({
        text: '',
        ...layoutAt(i),
      }))
    : splitIntoPages(result.text, parsedPageCount, layoutAt);

  const pagesWithImage = pages.filter((p) => p.imagePaintCount > 0).length;
  const coloredTextPageCount = coloredTextFlags.filter(Boolean).length;
  const landscapePageCount = landscapeFlags.filter(Boolean).length;
  const pairShare = frontShorterPairShare(pages);

  console.info('[extractPdfText] result', {
    pageCount,
    avgCharsPerPage: Math.round(avgCharsPerPage),
    pagesWithImage,
    coloredTextPageCount,
    landscapePageCount,
    frontShorterPairShare:
      pairShare == null ? null : Math.round(pairShare * 100) / 100,
    isDrmLocked,
    credentialProvided: credential != null,
    fontCacheReleases,
    fontReleaseFailed,
    durationMs: Date.now() - t0,
  });

  return {
    pages,
    pageCount,
    avgCharsPerPage,
    isDrmLocked,
    needsCredential: false,
    coloredTextPageCount,
  };
}

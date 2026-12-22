import type { CheerioAPI } from 'cheerio';
import type { DeckInfo } from './ClaudeService';
import { deterministicId } from './deterministicId';

const DECK_SEPARATOR = '::';
const NOTION_PAGE_ID = / [0-9a-f]{32}$/i;
const TEXT_EXTENSION = /\.(html?|md|markdown|txt)$/i;
const CONVERTED_SOURCE_EXTENSION =
  /\.(pdf|docx?|pptx?|xlsx?|csv|png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;

const SOURCE_FILE_EXTENSION =
  /\.(html?|md|markdown|txt|pdf|docx?|pptx?|xlsx?|csv|png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;
const PLACEHOLDER_FILE_NAMES = new Set([
  'deck',
  'default',
  'document',
  'file',
  'index',
  'page',
  'untitled',
  'untitled document',
  'upload',
]);
const NUMBERED_UNTITLED = /^untitled-\d+$/;
const MAX_ROOT_PREFIX_PARTS = 16;

const MAX_DECK_NAME_LENGTH = 120;
const MAX_RAW_CANDIDATE_LENGTH = 512;
const MIN_CUT_NAME_LENGTH = 3;
const WORD_JOINERS = String.fromCodePoint(0x200c, 0x200d);
const FULLWIDTH_COLON = String.fromCodePoint(0xff1a);
const ZERO_WIDTH_JOINER = String.fromCodePoint(0x200d);
const BENGALI_VIRAMA = String.fromCodePoint(0x9cd);
const MALAYALAM_VIRAMA = String.fromCodePoint(0xd4d);
const INVISIBLE_CHARS = new RegExp(
  `(?![${WORD_JOINERS}])[\\p{Cf}\\p{Default_Ignorable_Code_Point}]`,
  'gu'
);
const WORD_JOINER_CHARACTER = new RegExp(`[${WORD_JOINERS}]`);
const WORD_JOINER_RUN = new RegExp(`[${WORD_JOINERS}]+`, 'g');
const WHITESPACE = /\s/;
const LONE_SURROGATES = /[\uD800-\uDFFF]/gu;
const SPACES_AND_CONTROL_CHARS = /[\s\p{Cc}]+/gu;
const COLON_RUN = /\s*[:\uFF1A](?:\s*[:\uFF1A])+\s*/g;
const EDGE_COLONS_AND_SPACES = /^[\s:\uFF1A]+|[\s:\uFF1A]+$/g;
const GENERIC_DECK_NAMES = new Set(['untitled deck', 'deck name']);

export interface DocumentTitles {
  pageTitle: string;
  soleHeading: string;
  title: string;
}

export interface DocumentDeckName {
  name: string;
  fromFileName: boolean;
}

export function readDocumentTitles($: CheerioAPI): DocumentTitles {
  const headings = $('h1');
  return {
    pageTitle: $('h1.page-title').first().text(),
    soleHeading: headings.length === 1 ? headings.first().text() : '',
    title: $('title').first().text(),
  };
}

function endsAWord(character: string | undefined): boolean {
  return (
    character === undefined ||
    character === ':' ||
    character === FULLWIDTH_COLON ||
    WHITESPACE.test(character)
  );
}

function isLegacyFinalLetterJoiner(
  run: string,
  before: string | undefined
): boolean {
  return (
    run.startsWith(ZERO_WIDTH_JOINER) &&
    (before === BENGALI_VIRAMA || before === MALAYALAM_VIRAMA)
  );
}

function isAtWordEdge(run: string, text: string, offset: number): boolean {
  return endsAWord(text[offset - 1]) || endsAWord(text[offset + run.length]);
}

function withoutStrayJoiners(text: string): string {
  return text.replace(WORD_JOINER_RUN, (run: string, offset: number) => {
    if (isLegacyFinalLetterJoiner(run, text[offset - 1])) return run;
    return isAtWordEdge(run, text, offset) ? '' : run;
  });
}

function comparisonKey(name: string): string {
  if (!WORD_JOINER_CHARACTER.test(name)) return name.toLocaleLowerCase();
  return name
    .replace(WORD_JOINER_RUN, (run: string, offset: number) =>
      isAtWordEdge(run, name, offset) ? '' : run
    )
    .toLocaleLowerCase();
}

function cleanText(text: string): string {
  return withoutStrayJoiners(
    text
      .replace(INVISIBLE_CHARS, '')
      .replace(LONE_SURROGATES, '')
      .replace(SPACES_AND_CONTROL_CHARS, ' ')
  )
    .replace(SPACES_AND_CONTROL_CHARS, ' ')
    .trim();
}

function withoutEdgeColons(text: string): string {
  return text.replace(EDGE_COLONS_AND_SPACES, '');
}

function cappedAtWord(name: string): string {
  const characters = Array.from(name);
  if (characters.length <= MAX_DECK_NAME_LENGTH) return name;
  const lastSpace = characters.lastIndexOf(' ', MAX_DECK_NAME_LENGTH);
  const cut = withoutEdgeColons(
    characters
      .slice(0, lastSpace > 0 ? lastSpace : MAX_DECK_NAME_LENGTH)
      .join('')
  );
  const tidy = withoutStrayJoiners(cut);
  return Array.from(tidy).length < MIN_CUT_NAME_LENGTH ? '' : tidy;
}

function cleanDeckName(text: string): string {
  return cappedAtWord(
    withoutEdgeColons(
      cleanText(text.slice(0, MAX_RAW_CANDIDATE_LENGTH)).replace(
        COLON_RUN,
        ': '
      )
    )
  );
}

export function deckNameFromFileName(fileName: string): string {
  const normalized = fileName.replaceAll('\\', '/');
  return cleanText(
    normalized
      .slice(normalized.lastIndexOf('/') + 1)
      .replace(TEXT_EXTENSION, '')
      .replace(CONVERTED_SOURCE_EXTENSION, '')
      .replace(NOTION_PAGE_ID, '')
      .slice(0, MAX_RAW_CANDIDATE_LENGTH)
  );
}

function isPlaceholderName(name: string): boolean {
  const lower = name.toLowerCase();
  return PLACEHOLDER_FILE_NAMES.has(lower) || NUMBERED_UNTITLED.test(lower);
}

function fileDeckName(name: string): DocumentDeckName | undefined {
  return name.length > 0 && !isPlaceholderName(name)
    ? { name, fromFileName: true }
    : undefined;
}

// Spreadsheet, slide and PDF-text converters write the upload's file name
// into <title>, so a title with a source extension, or one that repeats the
// file name, is named like the file it came from.
function titleDeckName(
  title: string,
  sourceDeckName: string | undefined
): DocumentDeckName | undefined {
  const uncut = cleanText(title.slice(0, MAX_RAW_CANDIDATE_LENGTH));
  if (SOURCE_FILE_EXTENSION.test(uncut)) {
    return fileDeckName(cleanDeckName(deckNameFromFileName(uncut)));
  }
  const cleaned = cleanDeckName(title);
  if (sourceDeckName != null && sameName(cleaned, sourceDeckName)) {
    return fileDeckName(cleaned);
  }
  return cleaned.length > 0
    ? { name: cleaned, fromFileName: false }
    : undefined;
}

export function chooseDocumentDeckName(
  titles: DocumentTitles,
  sourceFileName: string | undefined
): DocumentDeckName | undefined {
  for (const heading of [titles.pageTitle, titles.soleHeading]) {
    const name = cleanDeckName(heading);
    if (name.length > 0) return { name, fromFileName: false };
  }
  const sourceDeckName =
    sourceFileName == null
      ? undefined
      : cleanDeckName(deckNameFromFileName(sourceFileName));
  return (
    titleDeckName(titles.title, sourceDeckName) ??
    fileDeckName(sourceDeckName ?? '')
  );
}

export function sectionDeckName(root: string, section: string): string {
  const cleanSection = cleanDeckName(section);
  return cleanSection.length > 0 && !sameName(cleanSection, root)
    ? `${root}${DECK_SEPARATOR}${cleanSection}`
    : root;
}

function sameName(a: string, b: string): boolean {
  return comparisonKey(a) === comparisonKey(b);
}

function deckNameParts(name: string): string[] {
  return name
    .split(DECK_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function sectionRunLength(parts: string[], section: string): number {
  const cleanSection = cleanDeckName(section);
  return cleanSection.length > 0 ? rootRunLength(parts, cleanSection) : 0;
}

function rootRunLength(parts: string[], root: string): number {
  const lastLength = Math.min(parts.length, MAX_ROOT_PREFIX_PARTS);
  let prefix = '';
  for (let length = 1; length <= lastLength; length += 1) {
    prefix =
      length === 1
        ? parts[0]
        : `${prefix}${DECK_SEPARATOR}${parts[length - 1]}`;
    if (prefix.length > MAX_RAW_CANDIDATE_LENGTH) return 0;
    if (sameName(cleanDeckName(prefix), root)) return length;
  }
  return 0;
}

function partsAfterRoot(
  parts: string[],
  root: string,
  section: string
): string[] {
  const runLength = rootRunLength(parts, root);
  if (runLength > 0) return parts.slice(runLength);
  const rootAt = parts.findIndex((part) => sameName(part, root));
  if (rootAt >= 0) return parts.slice(rootAt + 1);
  if (sectionRunLength(parts, section) > 0) return parts;
  return parts.slice(1);
}

function rootedName(name: string, root: string, section: string): string {
  const rest = partsAfterRoot(deckNameParts(name), root, section);
  const sectionDeck = sectionDeckName(root, section);
  if (rest.length === 0) return sectionDeck;
  const sectionRun = sectionDeck === root ? 0 : sectionRunLength(rest, section);
  if (sectionRun > 0) {
    return [sectionDeck, ...rest.slice(sectionRun)].join(DECK_SEPARATOR);
  }
  return [root, ...rest].join(DECK_SEPARATOR);
}

function renamed(deck: DeckInfo, name: string): DeckInfo {
  return name === deck.name
    ? deck
    : { ...deck, name, id: deterministicId(name) };
}

export function rootUnderDocumentDeck(
  decks: DeckInfo[],
  root: string | undefined,
  section = ''
): DeckInfo[] {
  if (root == null) return decks;
  return decks.map((deck) =>
    renamed(deck, rootedName(deck.name, root, section))
  );
}

export interface DocumentDeckRooting {
  root(
    decks: DeckInfo[],
    deckName: string | undefined,
    section?: string
  ): DeckInfo[];
  finish(decks: DeckInfo[]): DeckInfo[];
}

// A bare answer to a section request names the section, an answer that
// starts with the section names it too, and a generic placeholder is no
// choice at all; none of them may rename the document deck. An answer that
// spells the root, raw or cleaned, chose the root.
function chosenTopLevelName(
  name: string,
  root: string,
  section: string
): string | undefined {
  const parts = deckNameParts(name);
  if (rootRunLength(parts, root) > 0) return root;
  if (section !== '' && parts.length <= 1) return undefined;
  if (sectionRunLength(parts, section) > 0) return undefined;
  const top = parts[0];
  if (top == null || GENERIC_DECK_NAMES.has(top.toLocaleLowerCase())) {
    return undefined;
  }
  return top;
}

export function createDocumentDeckRooting(): DocumentDeckRooting {
  const chosenTopLevelNames = new Set<string>();
  let answersWithoutChoice = 0;
  let rootName: string | undefined;
  return {
    root(decks, deckName, section = '') {
      if (deckName == null) return decks;
      rootName = deckName;
      for (const deck of decks) {
        const chosen = chosenTopLevelName(deck.name, deckName, section);
        if (chosen == null) answersWithoutChoice += 1;
        else chosenTopLevelNames.add(chosen);
      }
      return rootUnderDocumentDeck(decks, deckName, section);
    },
    finish(decks) {
      const [agreed] = chosenTopLevelNames;
      if (
        rootName == null ||
        answersWithoutChoice > 0 ||
        chosenTopLevelNames.size !== 1 ||
        sameName(agreed, rootName)
      ) {
        return decks;
      }
      const root = rootName;
      return decks.map((deck) => {
        const parts = deckNameParts(deck.name);
        if (parts[0] !== root) return deck;
        return renamed(deck, [agreed, ...parts.slice(1)].join(DECK_SEPARATOR));
      });
    },
  };
}

// A document with no name of its own sent as several chunks would come back
// as one top-level deck per chunk, each named by its chunk alone. The first
// chunk's choice names the whole document, as one request would have.
// An answer with several top-level decks of its own (a deck per chapter) was
// split on purpose, so every other top-level deck nests under the root
// instead of folding into it.
export function createUnnamedDocumentRooting(): DocumentDeckRooting {
  let answerSplitIntoDecks = false;
  return {
    root(decks) {
      if (new Set(decks.map(chosenTopLevel).filter(Boolean)).size > 1) {
        answerSplitIntoDecks = true;
      }
      return decks;
    },
    finish(decks) {
      const root = decks.map(chosenTopLevel).find(Boolean);
      if (root == null || !answerSplitIntoDecks) {
        return rootUnderDocumentDeck(decks, root);
      }
      return decks.map((deck) => nestedUnderRoot(deck, root));
    },
  };
}

function chosenTopLevel(deck: DeckInfo): string | undefined {
  const top = deckNameParts(deck.name)[0];
  return top == null || GENERIC_DECK_NAMES.has(top.toLocaleLowerCase())
    ? undefined
    : top;
}

function nestedUnderRoot(deck: DeckInfo, root: string): DeckInfo {
  const top = chosenTopLevel(deck);
  const parts = deckNameParts(deck.name);
  if (top == null || rootRunLength(parts, root) > 0) {
    return renamed(deck, rootedName(deck.name, root, ''));
  }
  return renamed(deck, [root, ...parts].join(DECK_SEPARATOR));
}

export function buildDocumentDeckInstruction(documentDeckName: string): string {
  return `Deck: put every card in the deck ${JSON.stringify(documentDeckName)}; a sub-deck name must start with ${JSON.stringify(`${documentDeckName}${DECK_SEPARATOR}`)}.`;
}

import type { CheerioAPI } from 'cheerio';
import type { DeckInfo } from './ClaudeService';
import { deterministicId } from './deterministicId';

const DECK_SEPARATOR = '::';
const NOTION_PAGE_ID = / [0-9a-f]{32}$/i;
const TEXT_EXTENSION = /\.(html?|md|markdown|txt)$/i;
const CONVERTED_SOURCE_EXTENSION =
  /\.(pdf|docx?|pptx?|xlsx?|csv|png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;

const MAX_DECK_NAME_LENGTH = 120;
const MAX_RAW_CANDIDATE_LENGTH = 512;
const MIN_CUT_NAME_LENGTH = 3;
const INVISIBLE_CHARS = new RegExp(
  '[\\u00AD\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060\\u2066-\\u2069\\uFEFF]',
  'g'
);
const LONE_SURROGATES = /[\uD800-\uDFFF]/gu;
const SPACES_AND_CONTROL_CHARS = /[\s\u0000-\u001f\u007f\u0085]+/g;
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

function cleanText(text: string): string {
  return text
    .replace(INVISIBLE_CHARS, '')
    .replace(LONE_SURROGATES, '')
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
  return Array.from(cut).length < MIN_CUT_NAME_LENGTH ? '' : cut;
}

export function cleanDeckName(text: string): string {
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
  );
}

export function chooseDocumentDeckName(
  titles: DocumentTitles,
  sourceFileName: string | undefined
): DocumentDeckName | undefined {
  for (const candidate of [
    titles.pageTitle,
    titles.soleHeading,
    titles.title,
  ]) {
    const name = cleanDeckName(candidate);
    if (name.length > 0) return { name, fromFileName: false };
  }
  if (sourceFileName == null) return undefined;
  const name = cleanDeckName(deckNameFromFileName(sourceFileName));
  return name.length > 0 ? { name, fromFileName: true } : undefined;
}

export function sectionDeckName(root: string, section: string): string {
  const cleanSection = cleanDeckName(section);
  return cleanSection.length > 0 && !sameName(cleanSection, root)
    ? `${root}${DECK_SEPARATOR}${cleanSection}`
    : root;
}

function sameName(a: string, b: string): boolean {
  return a.toLocaleLowerCase() === b.toLocaleLowerCase();
}

function deckNameParts(name: string): string[] {
  return name
    .split(DECK_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function rootPrefixLength(parts: string[], root: string): number {
  for (let length = 2; length < parts.length; length += 1) {
    const prefix = cleanDeckName(parts.slice(0, length).join(DECK_SEPARATOR));
    if (sameName(prefix, root)) return length;
  }
  return 0;
}

function rootedName(name: string, root: string, section: string): string {
  const parts = deckNameParts(name);
  const prefixLength = rootPrefixLength(parts, root);
  if (prefixLength > 0) {
    return [root, ...parts.slice(prefixLength)].join(DECK_SEPARATOR);
  }
  const rootAt = parts.findIndex((part) => sameName(part, root));
  if (rootAt >= 0 && rootAt < parts.length - 1) {
    return [root, ...parts.slice(rootAt + 1)].join(DECK_SEPARATOR);
  }
  if (rootAt < 0 && parts.length > 1) {
    return [root, ...parts.slice(1)].join(DECK_SEPARATOR);
  }
  return sectionDeckName(root, section);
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

// A bare answer to a section request names the section, not a deck the
// model chose, and a generic placeholder is no choice at all; neither may
// rename the document deck.
function chosenTopLevelName(name: string, section: string): string | undefined {
  const parts = deckNameParts(name);
  if (section !== '' && parts.length <= 1) return undefined;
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
        const chosen = chosenTopLevelName(deck.name, section);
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

export function buildDocumentDeckInstruction(documentDeckName: string): string {
  return `This content is one part of a longer document. Put every card in the deck ${JSON.stringify(documentDeckName)}. A sub-deck is allowed only as ${JSON.stringify(`${documentDeckName}${DECK_SEPARATOR}<section>`)}.`;
}

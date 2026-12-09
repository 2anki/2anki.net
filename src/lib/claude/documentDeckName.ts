import type { CheerioAPI } from 'cheerio';
import type { DeckInfo } from './ClaudeService';
import { deterministicId } from './deterministicId';

const DECK_SEPARATOR = '::';
const NOTION_PAGE_ID = / [0-9a-f]{32}$/i;
const TEXT_EXTENSION = /\.(html?|md|markdown|txt)$/i;
const CONVERTED_SOURCE_EXTENSION = /\.(pdf|docx?|pptx?|xlsx?|csv)$/i;

const MAX_DECK_NAME_LENGTH = 120;
const MIN_CUT_NAME_LENGTH = 3;
const INVISIBLE_CHARS = /[​-‏‪-‮⁦-⁩﻿]/g;
const LONE_SURROGATES = /[\uD800-\uDFFF]/gu;
const SPACES_AND_CONTROL_CHARS = /[\s\u0000-\u001f\u007f\u0085]+/g;
const COLON_RUN = /\s*:(?:\s*:)+\s*/g;
const EDGE_COLONS_AND_SPACES = /^[\s:]+|[\s:]+$/g;

export interface DocumentTitles {
  pageTitle: string;
  soleHeading: string;
  title: string;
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
    withoutEdgeColons(cleanText(text).replace(COLON_RUN, ': '))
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
): string | undefined {
  const candidates = [
    titles.pageTitle,
    titles.soleHeading,
    titles.title,
    sourceFileName == null ? '' : deckNameFromFileName(sourceFileName),
  ];
  return candidates.map(cleanDeckName).find((name) => name.length > 0);
}

function deckNameParts(name: string): string[] {
  return name
    .split(DECK_SEPARATOR)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function rootedName(name: string, root: string, section: string): string {
  const parts = deckNameParts(name);
  const rootAt = parts.indexOf(root);
  if (rootAt >= 0)
    return [root, ...parts.slice(rootAt + 1)].join(DECK_SEPARATOR);
  if (parts.length > 1) return [root, ...parts.slice(1)].join(DECK_SEPARATOR);
  const cleanSection = cleanDeckName(section);
  return cleanSection.length > 0 && cleanSection !== root
    ? `${root}${DECK_SEPARATOR}${cleanSection}`
    : root;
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
  nameUsed(): string | undefined;
}

export function createDocumentDeckRooting(): DocumentDeckRooting {
  const chosenTopLevelNames = new Set<string>();
  let rootName: string | undefined;
  return {
    root(decks, deckName, section = '') {
      if (deckName == null) return decks;
      rootName = deckName;
      for (const deck of decks) {
        chosenTopLevelNames.add(deckNameParts(deck.name)[0] ?? '');
      }
      return rootUnderDocumentDeck(decks, deckName, section);
    },
    nameUsed() {
      return rootName;
    },
    finish(decks) {
      const [agreed] = chosenTopLevelNames;
      if (
        rootName == null ||
        chosenTopLevelNames.size !== 1 ||
        agreed === '' ||
        agreed === rootName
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

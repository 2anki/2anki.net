import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import type { DeckInfo } from './ClaudeService';

const DECK_SEPARATOR = '::';
const NOTION_PAGE_ID = / [0-9a-f]{32}$/i;
const TEXT_EXTENSION = /\.(html?|md|markdown|txt)$/i;
const CONVERTED_SOURCE_EXTENSION = /\.(pdf|docx?|pptx?|xlsx?|csv)$/i;

const MAX_DECK_NAME_LENGTH = 120;
const SPACES_AND_CONTROL_CHARS = /[\s\u0000-\u001f\u007f]+/g;
const SUB_DECK_SEPARATOR_IN_TEXT = /\s*:{2,}\s*/g;
const TRAILING_COLONS = /[\s:]+$/;

function cleanText(text: string): string {
  return text.replace(SPACES_AND_CONTROL_CHARS, ' ').trim();
}

function cappedAtWord(name: string): string {
  if (name.length <= MAX_DECK_NAME_LENGTH) return name;
  const lastSpace = name.lastIndexOf(' ', MAX_DECK_NAME_LENGTH);
  const cut =
    lastSpace > 0
      ? name.slice(0, lastSpace)
      : name.slice(0, MAX_DECK_NAME_LENGTH);
  return cut.replace(TRAILING_COLONS, '');
}

function deckNameFromText(text: string): string {
  return cappedAtWord(
    cleanText(text).replace(SUB_DECK_SEPARATOR_IN_TEXT, ': ')
  ).trim();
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

export function deriveDocumentDeckName(
  html: string,
  sourceFileName: string | undefined
): string | undefined {
  const $ = cheerio.load(html);
  const candidates = [
    deckNameFromText($('h1').first().text()),
    deckNameFromText($('title').first().text()),
    sourceFileName == null
      ? ''
      : deckNameFromText(deckNameFromFileName(sourceFileName)),
  ];
  return candidates.find((name) => name.length > 0);
}

function deckIdFor(name: string): number {
  const hex = createHash('sha1').update(name).digest('hex').slice(0, 13);
  return Number.parseInt(hex, 16) % 1e13;
}

function rootedName(name: string, documentDeckName: string): string {
  if (
    name === documentDeckName ||
    name.startsWith(`${documentDeckName}${DECK_SEPARATOR}`)
  ) {
    return name;
  }
  const separatorAt = name.indexOf(DECK_SEPARATOR);
  if (separatorAt < 0) return documentDeckName;
  return `${documentDeckName}${DECK_SEPARATOR}${name.slice(separatorAt + DECK_SEPARATOR.length)}`;
}

export function rootUnderDocumentDeck(
  decks: DeckInfo[],
  documentDeckName: string | undefined
): DeckInfo[] {
  if (documentDeckName == null) return decks;
  return decks.map((deck) => {
    const name = rootedName(deck.name, documentDeckName);
    return name === deck.name ? deck : { ...deck, name, id: deckIdFor(name) };
  });
}

export function buildDocumentDeckInstruction(documentDeckName: string): string {
  return `This content is one part of a longer document. Put every card in the deck ${JSON.stringify(documentDeckName)}. A sub-deck is allowed only as ${JSON.stringify(`${documentDeckName}${DECK_SEPARATOR}<section>`)}.`;
}

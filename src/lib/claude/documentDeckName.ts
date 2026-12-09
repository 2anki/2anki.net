import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';
import type { DeckInfo } from './ClaudeService';

const DECK_SEPARATOR = '::';
const NOTION_PAGE_ID = / [0-9a-f]{32}$/i;
const TEXT_EXTENSION = /\.(html?|md|markdown|txt)$/i;
const CONVERTED_SOURCE_EXTENSION = /\.(pdf|docx?|pptx?|xlsx?|csv)$/i;

function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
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
    cleanText($('h1').first().text()),
    cleanText($('title').first().text()),
    sourceFileName == null ? '' : deckNameFromFileName(sourceFileName),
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

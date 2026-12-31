import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';

import { File } from '../../zip/zip';
import {
  isHTMLFile,
  isMarkdownFile,
  isPlainText,
  isCSVFile,
} from '../../storage/checks';
import Deck from '../Deck';
import { isHtmlFitToParse } from '../htmlTooLargeToParse';
import Note from '../Note';
import CardOption from '../Settings';
import { PlainTextParser } from './PlainTextParser/PlainTextParser';
import { stripLeadingDeckNumbering } from '../helpers/stripLeadingDeckNumbering';
import { Flashcard, isClozeFlashcard } from './PlainTextParser/types';
import get16DigitRandomId from '../../../shared/helpers/get16DigitRandomId';
import { buildDeckStyle } from '../buildDeckStyle';
import {
  cellText,
  detectFieldColumns,
  rowsFromBuffer,
} from '../../../infrastracture/adapters/fileConversion/tabularRows';
import { escapeHtml } from '../../notion-render/escape';
import {
  findPlainTextQuestionPairs,
  PlainTextQuestionPair,
} from './findPlainTextQuestionPairs';
import { findPlainTextTermLines } from './findPlainTextTermLines';

function isStructuredFlashcard(card: Flashcard): boolean {
  if (isClozeFlashcard(card)) {
    return true;
  }
  return (
    'back' in card &&
    typeof card.back === 'string' &&
    card.back.trim().length > 0
  );
}

function hasCleanCards(result: { cards: Note[] } | null): boolean {
  return result != null && Deck.CleanCards(result.cards).length > 0;
}

class FallbackParser {
  droppedImageCount = 0;

  constructor(private readonly files: File[]) {}

  htmlToTextWithNewlines(html: string) {
    if (typeof html !== 'string' || !html.trim()) {
      console.warn(
        '[FallbackParser] htmlToTextWithNewlines called with invalid html:',
        html
      );
      return [];
    }
    const $ = cheerio.load(html);

    function processListItems(items: cheerio.Cheerio<AnyNode>) {
      let result = '';
      items.each((_, element) => {
        const itemText = $(element).text().trim();
        result += `• ${itemText}\n`;
      });
      return result;
    }

    const topLevelLists = $('ul, ol').filter(
      (_, element) => $(element).parents('ul, ol').length === 0
    );
    let items: string[] = [];
    topLevelLists.each((_, element) => {
      const listItems = $(element).children('li');
      const listText = processListItems(listItems);
      items.push(listText);
    });

    return items;
  }

  getTitleFromHTML(html: string) {
    const $ = cheerio.load(html);
    return $('title').text().trim();
  }

  getStyleTagFromString(html: string) {
    const $ = cheerio.load(html);
    const styleTag = $('style');

    if (styleTag.length === 0) {
      return ''; // No style tag found, return an empty string
    }

    return styleTag.text() ?? '';
  }

  /**
   * Extract bullet points from markdown content
   *
   * Matches lines starting with -, *, or + followed by one or more spaces or tabs,
   * and then any characters. This handles standard Markdown bullet point formats
   * as well as cloze deletion formats with backticks and equals separator.
   *
   * @param markdown markdown content
   * @returns array of bullet points or null if no bullet points found
   */
  getMarkdownBulletLists(markdown: string) {
    const bulletListRegex = /^[ \t]*[-*+][ \t]+.*/gm;
    return markdown.match(bulletListRegex);
  }

  /**
   * Return the correct title from markdown
   *
   * Notion can have two titles in Markdown files.
   * The first one is the title with a the id of the page.
   * The second one is the title of the page only.
   *
   * @param markdown user input markdown
   * @returns deck title
   */
  getTitleMarkdown(markdown: string) {
    return this.findTitleMarkdown(markdown) ?? 'Default';
  }

  private findTitleMarkdown(markdown: string): string | undefined {
    const headingRegex = /^(#{1,6})\s+(.*)$/gm;
    const matches = [...markdown.matchAll(headingRegex)];
    if (matches.length >= 2) {
      return matches[1][2]; // return second match
    } else if (matches.length > 0) {
      return matches[0][2];
    }
    return undefined;
  }

  mapCardsToNotes(cards: Flashcard[]): Note[] {
    return cards.filter(Boolean).map((card, index) => {
      const note = new Note(card.front, '');
      note.number = index;
      if (isClozeFlashcard(card)) {
        note.cloze = true;
      } else {
        note.back = card.back;

        if (!note.back || note.back.trim().length === 0) {
          const parts = note.name.split('\n');
          if (parts.length > 1) {
            note.name = parts[0];
            note.back = parts.slice(1).join('\n');
          }
        }
      }
      return note;
    });
  }

  isTabSeparated(contents: string): boolean {
    const lines = contents.split('\n').filter((line) => line.trim().length > 0);
    if (lines.length === 0) return false;
    const tabLines = lines.filter((line) => line.includes('\t'));
    return tabLines.length > lines.length / 2;
  }

  parseTabSeparated(contents: string): Note[] {
    const notes: Note[] = [];
    for (const line of contents.split('\n')) {
      if (line.trim().length === 0) {
        continue;
      }
      if (line.includes('\t')) {
        const [front, ...rest] = line.split('\t');
        const note = new Note(front.trim(), '');
        note.back = rest.join('\t').trim();
        note.number = notes.length;
        notes.push(note);
      } else if (
        notes.length > 0 &&
        !this.isHeadingLine(line) &&
        !this.isPlecoCategoryLine(line)
      ) {
        this.appendDefinitionLine(notes[notes.length - 1], line.trim());
      }
    }
    return notes.filter((note) => note.name.length > 0 && note.back.length > 0);
  }

  private isHeadingLine(line: string): boolean {
    return /^#{1,6}\s/.test(line.trim());
  }

  private isPlecoCategoryLine(line: string): boolean {
    return /^\/\/[^\s/]/.test(line.trim());
  }

  private appendDefinitionLine(note: Note, line: string): void {
    note.back = note.back.length > 0 ? `${note.back}\n${line}` : line;
  }

  isCommaSeparated(contents: string): boolean {
    const lines = contents
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length < 3) return false;
    if (
      lines.some(
        (line) =>
          line.includes('\t') ||
          line.includes(' - ') ||
          line.includes(' = ') ||
          line.startsWith('"')
      )
    ) {
      return false;
    }
    const pairLines = lines.filter((line) => {
      const commaIndex = line.indexOf(',');
      return (
        line.split(',').length === 2 &&
        line.slice(0, commaIndex).trim().length > 0 &&
        line.slice(commaIndex + 1).trim().length > 0
      );
    });
    return pairLines.length >= lines.length * 0.9;
  }

  private readonly fieldSeparators = ['\t', ' - ', ' = ', ','] as const;

  private detectFieldSeparator(segments: string[]): string | null {
    for (const separator of this.fieldSeparators) {
      const withSeparator = segments.filter((segment) =>
        this.hasFieldSeparator(segment, separator)
      );
      if (withSeparator.length >= segments.length * 0.9) {
        return separator;
      }
    }
    return null;
  }

  private hasFieldSeparator(segment: string, separator: string): boolean {
    if (separator === ',') {
      return /,\S/.test(segment);
    }
    return segment.includes(separator);
  }

  private rowSegments(contents: string): string[] {
    return contents
      .split(';')
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);
  }

  private isTermLikeFront(front: string): boolean {
    const trimmed = front.trim();
    if (trimmed.length === 0 || /[.!?]/.test(trimmed)) {
      return false;
    }
    return trimmed.split(/\s+/).length <= 3;
  }

  isSemicolonRowSeparated(contents: string): boolean {
    const segments = this.rowSegments(contents);
    if (
      segments.length < 3 ||
      segments.some((segment) => segment.includes('\n'))
    ) {
      return false;
    }
    const separator = this.detectFieldSeparator(segments);
    if (separator == null) {
      return false;
    }
    const termLikeFronts = segments.filter((segment) => {
      const separatorIndex = segment.indexOf(separator);
      return (
        separatorIndex > 0 &&
        this.isTermLikeFront(segment.slice(0, separatorIndex))
      );
    });
    return termLikeFronts.length >= segments.length * 0.9;
  }

  parseSemicolonRows(contents: string): Note[] {
    const segments = this.rowSegments(contents);
    const separator = this.detectFieldSeparator(segments);
    if (separator == null) {
      return [];
    }
    return segments
      .filter((segment) => segment.indexOf(separator) > 0)
      .map((segment, index) => {
        const separatorIndex = segment.indexOf(separator);
        const note = new Note(segment.slice(0, separatorIndex).trim(), '');
        note.back = segment.slice(separatorIndex + separator.length).trim();
        note.number = index;
        return note;
      })
      .filter((note) => note.name.length > 0 && note.back.length > 0);
  }

  parseCommaSeparated(contents: string): Note[] {
    return contents
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.includes(','))
      .map((line, index) => {
        const commaIndex = line.indexOf(',');
        const note = new Note(line.slice(0, commaIndex).trim(), '');
        note.back = line.slice(commaIndex + 1).trim();
        note.number = index;
        return note;
      })
      .filter((note) => note.name.length > 0 && note.back.length > 0);
  }

  private parseHTMLFile(
    contents: string,
    fileName: string
  ): { cards: Note[]; deckName: string } {
    const plainText = this.htmlToTextWithNewlines(contents).join('\n');
    const plainTextParser = new PlainTextParser();
    const found = plainTextParser.parse(plainText);
    return {
      cards: this.mapCardsToNotes(found),
      deckName: this.getTitleFromHTML(contents) ?? fileName,
    };
  }

  private parseTextFile(
    contents: string,
    fileName: string
  ): { cards: Note[]; deckName: string; guidDeckName?: string } | null {
    if (this.isSemicolonRowSeparated(contents)) {
      return {
        cards: this.parseSemicolonRows(contents),
        deckName: fileName.replace(/\.[^/.]+$/, ''),
      };
    }
    if (this.isTabSeparated(contents)) {
      return {
        cards: this.parseTabSeparated(contents),
        deckName: fileName.replace(/\.[^/.]+$/, ''),
      };
    }
    const items = this.getMarkdownBulletLists(contents);
    if (items) {
      const plainTextParser = new PlainTextParser();
      const found = plainTextParser.parse(items.join('\n'));
      const title = this.findTitleMarkdown(contents);
      return {
        cards: this.mapCardsToNotes(found),
        deckName: title ?? fileName.replace(/\.[^/.]+$/, ''),
        guidDeckName: title == null ? 'Default' : undefined,
      };
    }
    if (this.isCommaSeparated(contents)) {
      return {
        cards: this.parseCommaSeparated(contents),
        deckName: fileName.replace(/\.[^/.]+$/, ''),
      };
    }
    return this.parseUnstructuredText(contents, fileName);
  }

  /**
   * Last resort for a .txt/.md file with no tabs and no bullet markers: parse
   * one card per line so `question - answer` / `question = answer` pairs still
   * become cards. Each line is fed to PlainTextParser as its own chunk (it
   * otherwise only splits on blank lines), and only structured cards — a cloze
   * or a non-empty back — are kept, so a file of plain prose stays an empty
   * deck instead of producing one junk card.
   */
  private parseUnstructuredText(
    contents: string,
    fileName: string
  ): { cards: Note[]; deckName: string } | null {
    const lines = contents
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return null;
    }
    const plainTextParser = new PlainTextParser();
    const structured = plainTextParser
      .parse(lines.join('\n\n'))
      .filter(isStructuredFlashcard);
    if (structured.length === 0) {
      return null;
    }
    const title = this.getTitleMarkdown(contents);
    return {
      cards: this.mapCardsToNotes(structured),
      deckName: title === 'Default' ? fileName.replace(/\.[^/.]+$/, '') : title,
    };
  }

  private questionPairDeck(
    pairs: PlainTextQuestionPair[],
    contents: string,
    fileName: string
  ): { cards: Note[]; deckName: string } {
    const heading = /^#{1,6}[ \t]+(\S.*)$/m.exec(
      contents.replace(/^\uFEFF/, '')
    );
    return {
      cards: pairs.map((pair, index) => {
        const note = new Note(
          pair.question.map(escapeHtml).join('<br>'),
          pair.answer.map(escapeHtml).join('<br>')
        );
        note.number = index;
        return note;
      }),
      deckName: heading?.[1].trim() ?? fileName.replace(/\.[^/.]+$/, ''),
    };
  }

  private parsePlainTextFile(
    contents: string,
    fileName: string
  ): { cards: Note[]; deckName: string; guidDeckName?: string } | null {
    const result = this.parseTextFile(contents, fileName);
    if (hasCleanCards(result)) {
      return result;
    }
    const questionPairs = findPlainTextQuestionPairs(contents);
    if (questionPairs.length > 0) {
      return this.questionPairDeck(questionPairs, contents, fileName);
    }
    const termLines = findPlainTextTermLines(contents);
    return termLines.length > 0
      ? this.questionPairDeck(termLines, contents, fileName)
      : result;
  }

  private parseCSVFile(
    contents: Uint8Array,
    fileName: string
  ): { cards: Note[]; deckName: string; clean: boolean } {
    const rows = rowsFromBuffer(Buffer.from(contents), fileName);
    const named = rows.length > 0 ? detectFieldColumns(rows[0]) : null;
    const frontIndex = named?.frontIndex ?? 0;
    const backIndex = named?.backIndex ?? 1;
    const dataRows = named ? rows.slice(1) : rows;

    const cards = dataRows
      .map((row, index) => {
        const note = new Note(
          cellText(row[frontIndex]),
          cellText(row[backIndex])
        );
        note.number = index;
        return note;
      })
      .filter((note) => note.name.trim().length > 0);

    return {
      cards,
      deckName: fileName?.replace(/\.[^/.]+$/, '') ?? 'Default',
      clean: false,
    };
  }

  private resolveDeckName(settings: CardOption, derived: string): string {
    if (settings.deckName != null && settings.deckName.trim() !== '') {
      return settings.deckName;
    }
    return settings.removeDeckNameNumbering
      ? stripLeadingDeckNumbering(derived)
      : derived;
  }

  private countHtmlImages(html: string): number {
    const $ = cheerio.load(html);
    return $('img[src]').filter((_i, element) => {
      const image = $(element);
      const src = image.attr('src') ?? '';
      return (
        src.trim() !== '' &&
        !image.hasClass('icon') &&
        !image.hasClass('page-cover-image')
      );
    }).length;
  }

  run(settings: CardOption) {
    const decks = [];

    for (const file of this.files) {
      const contents = file.contents?.toString();
      if (!contents) {
        continue;
      }

      let result: {
        cards: Note[];
        deckName: string;
        guidDeckName?: string;
        clean?: boolean;
      } | null = null;
      let imagesDroppedByFlatten = 0;

      if (isHTMLFile(file.name)) {
        if (!isHtmlFitToParse(contents)) continue;
        result = this.parseHTMLFile(contents, file.name);
        if (settings.embedImages) {
          imagesDroppedByFlatten = this.countHtmlImages(contents);
        }
      } else if (isPlainText(file.name)) {
        result = this.parsePlainTextFile(contents, file.name);
      } else if (isMarkdownFile(file.name)) {
        result = this.parseTextFile(contents, file.name);
      } else if (isCSVFile(file.name)) {
        result = this.parseCSVFile(file.contents as Uint8Array, file.name);
      }

      if (!result || result.cards.length === 0) {
        continue;
      }

      const clean = result.clean !== false;
      const cards = clean ? Deck.CleanCards(result.cards) : result.cards;

      if (cards.length > 0) {
        this.droppedImageCount += imagesDroppedByFlatten;
      }

      // An explicit deck name wins over the filename, matching DeckParser and
      // making the `applied.deckName` the API reports back actually true.
      const deckName = this.resolveDeckName(settings, result.deckName);
      const deck = new Deck(
        deckName,
        cards,
        '',
        buildDeckStyle(settings),
        get16DigitRandomId(),
        settings
      );
      if (result.guidDeckName != null) {
        const guidDeckName = this.resolveDeckName(
          settings,
          result.guidDeckName
        );
        if (guidDeckName !== deckName) {
          deck.guidDeckName = guidDeckName;
        }
      }

      decks.push(deck);
    }
    return decks;
  }
}

export default FallbackParser;

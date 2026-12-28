import * as cheerio from 'cheerio';
import type { Cheerio, CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { replaceWithCardHtml } from '../../../lib/parser/loadCardHtml';
import { escapeHtml } from '../../../lib/notion-render/escape';

function isAnswerOption(text: string): boolean {
  return /^\*?[A-Za-z][.)]\s/.test(text.trim());
}

function isCorrectAnswer(text: string): boolean {
  return text.trim().startsWith('*');
}

function stripAsterisk(text: string): string {
  return text.trim().replace(/^\*/, '');
}

function buildToggle(
  question: string,
  options: string[],
  correctAnswers: string[]
): string {
  const optionsHTML = options.map((opt) => `<li>${opt}</li>`).join('');
  const answerHTML = correctAnswers
    .map((a) => `<strong>${a}</strong>`)
    .join('<br />');

  return `<details><summary>${question}<br /><ul>${optionsHTML}</ul></summary>${answerHTML}</details>`;
}

function looksLikeFlashcard(parts: string[]): boolean {
  if (parts.length <= 1) return false;
  const answerLines = parts.slice(1);
  return answerLines.some((line) => isCorrectAnswer(line));
}

function processListItem(html: string): string | null {
  const parts = html
    .split(/<br\s*\/?>/i)
    .map((p) => p.trim())
    .filter(Boolean);

  if (!looksLikeFlashcard(parts)) {
    return null;
  }

  const question = parts[0];
  const answerLines = parts.slice(1);

  const hasMarkedAnswers = answerLines.some((line) => isCorrectAnswer(line));

  if (!hasMarkedAnswers) {
    return null;
  }

  const options: string[] = [];
  const correctAnswers: string[] = [];

  for (const line of answerLines) {
    const cleaned = stripAsterisk(line);
    options.push(cleaned);
    if (isCorrectAnswer(line)) {
      correctAnswers.push(cleaned);
    }
  }

  return buildToggle(question, options, correctAnswers);
}

const PARAGRAPH_FAN_OUT_MIN_ITEMS = 4;
const PARAGRAPH_FAN_OUT_MAX_CHARS = 200;
const PARAGRAPH_FAN_OUT_MIN_SHORT_RATIO = 0.8;

interface ParagraphFanOut {
  units: string[];
  contextParts: string[];
}

function collectParagraphFanOut(
  $: any,
  siblings: any[]
): ParagraphFanOut | null {
  const units: string[] = [];
  const contextParts: string[] = [];
  let longCount = 0;

  for (const el of siblings) {
    const $el = $(el);
    if (!$el.is('p') || $el.find('img').length > 0) return null;

    const text = $el.text().replaceAll('\u00a0', ' ').trim();
    if (text.length === 0) continue;

    if (text.length <= PARAGRAPH_FAN_OUT_MAX_CHARS) {
      const inner = $el.html();
      if (inner != null && inner.trim().length > 0) units.push(inner);
    } else {
      longCount += 1;
      contextParts.push($.html(el));
    }
  }

  if (units.length < PARAGRAPH_FAN_OUT_MIN_ITEMS) return null;
  const shortRatio = units.length / (units.length + longCount);
  if (shortRatio < PARAGRAPH_FAN_OUT_MIN_SHORT_RATIO) return null;

  return { units, contextParts };
}

const CARD_FILTER_MARKERS = ['🍒', '🥑'];

interface BulletCard {
  question: string | null;
  answer: string;
}

function hasTextOrImage(
  nodes: Cheerio<AnyNode>,
  strikethroughBecomesTag: boolean
): boolean {
  const pending: AnyNode[] = nodes.toArray();
  while (pending.length > 0) {
    const node = pending.pop();
    if (node == null) continue;
    if (node.type === 'text') {
      if (node.data.trim().length > 0) return true;
      continue;
    }
    if (node.type !== 'tag') continue;
    if (node.name === 'img') return true;
    if (node.name === 'del' && strikethroughBecomesTag) continue;
    for (const child of node.children) {
      pending.push(child);
    }
  }
  return false;
}

function toBulletCard(
  $: CheerioAPI,
  li: Element,
  strikethroughBecomesTag: boolean
): BulletCard {
  const nestedLists = $(li).children('ul, ol');
  const ownContent = $(li)
    .contents()
    .filter((_, node) => !$(node).is('ul, ol'));

  if (
    hasTextOrImage(ownContent, strikethroughBecomesTag) &&
    hasTextOrImage(nestedLists, strikethroughBecomesTag)
  ) {
    return { question: $.html(ownContent), answer: $.html(nestedLists) };
  }
  return { question: null, answer: $(li).html() ?? '' };
}

function withHeadingMarkers(
  question: string,
  answer: string,
  heading: string
): string {
  const missing = CARD_FILTER_MARKERS.filter(
    (marker) =>
      heading.includes(marker) &&
      !question.includes(marker) &&
      !answer.includes(marker)
  );
  return [question, ...missing].join(' ');
}

function buildSectionToggles(
  $: any,
  summary: string,
  siblings: any[],
  options: PreprocessDocxOptions
): string {
  if (options.bulletFanOut !== true) {
    const contentHTML = siblings.map((el: any) => $.html(el)).join('');
    return `<details><summary>${summary}</summary>${contentHTML}</details>`;
  }

  const bullets: BulletCard[] = [];
  const otherParts: string[] = [];

  for (const el of siblings) {
    const $el = $(el);
    if ($el.is('ul, ol')) {
      $el.children('li').each((_: number, li: any) => {
        const bullet = toBulletCard(
          $,
          li,
          options.strikethroughBecomesTag === true
        );
        if (bullet.answer.trim().length > 0) {
          bullets.push(bullet);
        }
      });
    } else {
      const html = $.html(el);
      if (html) otherParts.push(html);
    }
  }

  let units = bullets;
  let contextParts = otherParts;

  if (bullets.length === 0) {
    const paragraphFanOut = collectParagraphFanOut($, siblings);
    if (paragraphFanOut === null) {
      return `<details><summary>${summary}</summary>${otherParts.join('')}</details>`;
    }
    units = paragraphFanOut.units.map((answer) => ({ question: null, answer }));
    contextParts = paragraphFanOut.contextParts;
  }

  const toggles: string[] = [];
  if (contextParts.length > 0) {
    toggles.push(
      `<details><summary>${summary}</summary>${contextParts.join('')}</details>`
    );
  }
  units.forEach((unit, index) => {
    const cue =
      units.length > 1 ? `${summary} — ${index + 1}/${units.length}` : summary;
    const front =
      unit.question == null
        ? cue
        : withHeadingMarkers(unit.question, unit.answer, summary);
    toggles.push(
      `<details><summary>${front}</summary>${unit.answer}</details>`
    );
  });
  return toggles.join('');
}

function convertHeadingsToToggles(
  $: any,
  originalHTML: string,
  options: PreprocessDocxOptions
): string {
  const headings = $('h1, h2, h3, h4, h5, h6');
  if (headings.length === 0) {
    return originalHTML;
  }

  let converted = false;

  headings.each((_: number, heading: any) => {
    const $heading = $(heading);
    const headingText = $heading.text().trim();
    const hasImage = $heading.find('img').length > 0;
    if (!headingText && !hasImage) return;

    const summary = hasImage
      ? ($heading.html() ?? '')
      : escapeHtml(headingText);

    const sectionSiblings: any[] = [];
    let sibling = $heading.next();

    while (sibling.length > 0 && !sibling.is('h1, h2, h3, h4, h5, h6')) {
      sectionSiblings.push(sibling.get(0));
      sibling = sibling.next();
    }

    if (sectionSiblings.length === 0) return;

    const toggles = buildSectionToggles($, summary, sectionSiblings, options);

    sectionSiblings.forEach(() => {
      const next = $heading.next();
      if (next.length > 0 && !next.is('h1, h2, h3, h4, h5, h6')) {
        next.remove();
      }
    });

    replaceWithCardHtml($heading, toggles);
    converted = true;
  });

  return converted ? $.html() : originalHTML;
}

export interface PreprocessDocxOptions {
  bulletFanOut?: boolean;
  strikethroughBecomesTag?: boolean;
}

export function preprocessDocxHTML(
  html: string,
  options: PreprocessDocxOptions = {}
): string {
  const $ = cheerio.load(html, { xmlMode: false });

  let mcConverted = false;
  const lists = $('ol, ul');

  lists.each((_, list) => {
    const items = $(list).find('> li');
    const toggles: string[] = [];
    let hasFlashcards = false;

    items.each((__, li) => {
      const itemHTML = $(li).html() ?? '';
      const result = processListItem(itemHTML);
      if (result !== null) {
        toggles.push(result);
        hasFlashcards = true;
      }
    });

    if (hasFlashcards) {
      replaceWithCardHtml($(list), toggles.join('\n'));
      mcConverted = true;
    }
  });

  if (mcConverted) {
    return $.html();
  }

  return convertHeadingsToToggles($, html, options);
}

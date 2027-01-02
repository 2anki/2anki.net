import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import CustomExporter from '../../lib/parser/exporters/CustomExporter';
import UsersRepository from '../../data_layer/UsersRepository';
import { CheckMonthlyCardLimitUseCase } from '../users/CheckMonthlyCardLimitUseCase';
import { templateForbidsCloze } from './chatTemplates';
import { buildDeckStyle } from '../../lib/parser/buildDeckStyle';
import CardOption from '../../lib/parser/Settings/CardOption';

export interface ChatDeckCard {
  front: string;
  back: string;
  options?: string[];
  correctIndex?: number;
  rationale?: string;
  template?: string;
  tags?: string[];
}

export interface ChatDeckInput {
  cards: ChatDeckCard[];
  deckName: string;
  templateSlug?: string | null;
  userId: string | number;
  isPaying: boolean;
}

const SIGNATURE_WINDOW = 500;
const RETURN_TYPE_LIMIT = 200;
const REGEX_DEFAULT_LIMIT = 100;
const LIST_ITEM_PREFIX_LIMIT = 200;

// A slash after a punctuation mark may be the end of a regex. A
// candidate cannot run past the closing parenthesis of the function.
function regexFitsParameter(text: string, slash: number): boolean {
  let groups = 0;
  let inClass = false;
  const end = Math.min(text.length, slash + 1 + REGEX_DEFAULT_LIMIT);
  for (let i = slash + 1; i < end; i++) {
    const ch = text[i];
    if (ch === '\n' || ch === '<') return false;
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '[') inClass = true;
    if (ch === ']') inClass = false;
    if (inClass) continue;
    if (ch === '/') return true;
    if (ch === '(') groups++;
    if (ch === ')') {
      if (groups === 0) return false;
      groups--;
    }
  }
  return false;
}

// Match the opening parenthesis, including when a parameter itself
// takes a callback. An application like f(x) in a formula is not a
// parameter list, so its arrow must not absorb a following paragraph.
function lastParameters(type: string) {
  const head = type.replace(/\/\*[\s\S]*?\*\//g, ' ').trimEnd();
  if (!head.endsWith(')')) return null;
  // Work backwards so apostrophes elsewhere on the card cannot open
  // a string inside the function.
  let depth = 1;
  let quote = '';
  for (let i = head.length - 2; i >= 0; i--) {
    const ch = head[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      let slashes = 0;
      while (head[i - 1 - slashes] === '\\') slashes++;
      if (slashes % 2 === 0) {
        if (quote === ch) quote = '';
        else if (!quote) quote = ch;
      }
    } else if (!quote && ch === ')') depth++;
    else if (!quote && ch === '(') {
      depth--;
      if (depth === 0)
        return {
          before: head.slice(0, i).trimEnd(),
          parameters: head.slice(i + 1, -1).trim(),
        };
    }
  }
  return null;
}

// A type predicate names a parameter of its enclosing function. In
// "Quiz (A): ratio is (A:B)" the label (A) does not declare "ratio".
function namesParameter(subject: string, outer: string) {
  const predicate =
    /(?:^|=>|[:(,])\s*(?:asserts\s+)?([$_\p{ID_Start}][$\p{ID_Continue}]*)$/u.exec(
      subject
    );
  if (!predicate) return false;
  const target = predicate[1];
  if (target === 'this') return true;
  const source = subject.slice(0, predicate.index) || outer;
  const parameters = lastParameters(source)?.parameters;
  if (parameters && hasBinding(parameters, target)) return true;
  if (!source.includes('/')) return false;
  // Limit the quote scan to the arguments. An earlier possessive
  // apostrophe in the explanation cannot start a string here.
  if (
    parameters?.includes('/') &&
    hasBinding(maskParameterLiterals(parameters, 'code'), target)
  )
    return true;
  // A regex default such as /\(/ can hide the opening parenthesis.
  // Recover the bounds from the masked window in that case.
  const recovered = lastParameters(maskParameterLiterals(source, 'mixed'));
  if (recovered && hasBinding(recovered.parameters, target)) return true;
  // A parenthesis may enclose the explanation itself. Retry the same
  // window with prose apostrophes only when the two readings can differ.
  if (!source.includes("'")) return false;
  const prose = lastParameters(maskParameterLiterals(source, 'prose'));
  return !!prose && hasBinding(prose.parameters, target);
}

// Only mask this bounded name lookup. Read complete tokens in order.
// URLs can contain //, comments can separate = from a regex, and a
// regex character class can itself contain comment delimiters.
function maskParameterLiterals(
  source: string,
  context: 'code' | 'mixed' | 'prose'
) {
  const literal =
    /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`/y;
  const comment = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*(?=[\r\n])/y;
  const pattern =
    /\/(?![*/])(?:\\.|[^/\\[\r\n]|\[(?:\\.|[^\]\\\r\n])*\])*\/[a-z]*/y;
  let masked = '';
  let previous = '';
  let depth = 0;
  for (let i = 0; i < source.length;) {
    const ch = source[i];
    if (ch === '/') {
      comment.lastIndex = i;
      if (comment.test(source)) {
        masked += ' ';
        i = comment.lastIndex;
        continue;
      }
    }
    const token = ch === '/' && /[=(,:?|&!]/.test(previous) ? pattern : literal;
    token.lastIndex = i;
    // A comment can hide the parameter boundary from the reverse scan.
    // In this forward scan, only count parentheses outside tokens.
    const apostrophe =
      (context === 'prose' || (context === 'mixed' && depth === 0)) &&
      ch === "'" &&
      /\p{L}/u.test(source[i - 1] ?? '') &&
      /[\p{L}\s]/u.test(source[i + 1] ?? '');
    if (!apostrophe && token.test(source)) {
      masked += '0';
      previous = '0';
      i = token.lastIndex;
      continue;
    }
    if (ch === '(') depth++;
    if (ch === ')' && depth) depth--;
    if (!/\s/.test(ch)) previous = ch;
    masked += ch;
    i++;
  }
  return masked;
}

function hasBinding(parameters: string, target: string) {
  return parameters
    .split(',')
    .some(
      (parameter) =>
        /^(?:\.\.\.\s*)?([$_\p{ID_Start}][$\p{ID_Continue}]*)/u.exec(
          parameter.trim()
        )?.[1] === target
    );
}

function endsInCallback(type: string, outer: string): boolean {
  const signature = lastParameters(type);
  if (!signature) return false;
  const { before, parameters } = signature;
  const guard = /\s+(is|extends)(?:\s+(?:abstract\s+)?new)?$/.exec(before);
  if (guard) {
    const subject = before.slice(0, guard.index).trim();
    if (!subject || (guard[1] === 'is' && !namesParameter(subject, outer)))
      return false;
    if (!parameters) return true;
    // A binding starts with an identifier, a rest parameter or a pattern.
    return (
      parameters.includes(':') &&
      /^(?:\.\.\.\s*)?[$_\p{ID_Start}{[]/u.test(parameters)
    );
  }
  return /(?:^|[:|&<,([{>?])(?:\s*(?:abstract\s+)?new)?$/.test(before);
}

// Only an arrow in the same bounded annotation can complete a signature.
// Structural tags (especially the next list item) start another example.
function arrowAfterParameters(tail: string, outer = ''): string | null {
  const start = /^\s*:?/.exec(tail)?.[0] ?? '';
  if (!start.endsWith(':'))
    return tail.startsWith('=>', start.length) ? start + '=>' : null;
  const type = tail.slice(start.length, start.length + RETURN_TYPE_LIMIT + 2);
  let end = 0;
  // In a callback return type, the first arrow belongs to the callback.
  // Read each successive part in the same 200-character window.
  while (end < type.length) {
    const part = /^[^=\n]+=>/.exec(type.slice(end))?.[0];
    if (!part || !validReturnPart(part)) break;
    end += part.length;
    if (!endsInCallback(type.slice(0, end - 2), outer)) break;
  }
  return end ? start + type.slice(0, end) : null;
}

function validReturnPart(annotation: string): boolean {
  if (/<\/|<(?:li|ul|ol|div|br|hr|wbr)(?=[\s/>])/i.test(annotation))
    return false;
  for (const tag of annotation.matchAll(/<p(?=\s*\/?>|\s+[\w:.-]+\s*=)/gi)) {
    const index = tag.index;
    if (annotation[index + 2] !== '>') return false;
    const attached = /[\w$]/.test(annotation[index - 1] ?? '');
    const rest = annotation.slice(index + 3);
    if (tag[0] === '<p') {
      // A tuple can continue after Promise<p>, but a new paragraph such
      // as Alpha<p>(B) must not borrow the next example's arrow.
      if (!attached || !/^\s*(?:=>|[>,;|&\]})?:]|\[\s*\]|extends\b)/.test(rest))
        return false;
      continue;
    }
    // Array<P> and nested callback types such as { id: <P>(v: P) => P }.
    if (attached) continue;
    const before = annotation.slice(0, index).trimEnd();
    if (
      (before && !':|&<,([{'.includes(before[before.length - 1])) ||
      !/^\s*\(/.test(rest)
    )
      return false;
  }
  return true;
}

// Require the closing parameter list and the return annotation before
// treating lowercase <p> as code. A paragraph may itself start with =>.
function lowercaseTypeArguments(text: string) {
  const result = new Set<number>();
  if (!text.includes('<p>')) return result;
  for (const close of text.matchAll(/\)(?=\s*:)/g)) {
    const start = close.index + 1;
    const params = text.slice(Math.max(0, start - SIGNATURE_WINDOW), start);
    if (/\(\s*\d+\s*\)$/.test(params)) continue;
    const annotation = arrowAfterParameters(
      text.slice(start, start + SIGNATURE_WINDOW),
      params
    );
    if (!annotation) continue;
    for (const tag of annotation.matchAll(/<p>/g))
      result.add(start + tag.index);
  }
  return result;
}

// An arrow must follow the balanced parameter list. A later example
// in a numbered paragraph, such as (1) f(x) => x, is separate text.
function beginsArrowSignature(text: string, offset: number): boolean {
  const suffix = text.slice(offset, offset + SIGNATURE_WINDOW);
  if (/^>\s*\(\s*\d+\s*\)/.test(suffix)) return false;
  const flat = /^>\s*\([^()\n]*\)/.exec(suffix);
  if (flat && arrowAfterParameters(suffix.slice(flat[0].length))) return true;
  const start = /^>\s*\(/.exec(suffix);
  if (!start) return false;
  let depth = 1;
  let quote = '';
  let inClass = false;
  let previous = '';
  for (let i = start[0].length; i < suffix.length; i++) {
    const ch = suffix[i];
    if (ch === '\n' || ch === '<') return false;
    if (ch === '\\') {
      // Escaped punctuation in strings and regular expression defaults
      // does not open or close the parameter list.
      i++;
    } else if (quote) {
      if (quote === '/' && ch === '[') inClass = true;
      if (quote === '/' && ch === ']') inClass = false;
      if (ch === quote && !inClass) quote = '';
    } else if (
      ch === '/' &&
      /[=(,?|:]/.test(previous) &&
      !suffix.startsWith('//', i) &&
      !suffix.startsWith('/*', i) &&
      regexFitsParameter(suffix, i)
    ) {
      // A default or call argument can start with a regex literal.
      quote = '/';
    } else if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return arrowAfterParameters(suffix.slice(i + 1)) != null;
    }
    if (!/\s/.test(ch)) previous = ch;
  }
  return false;
}

// Keep comparisons and generic types literal. Only an opening tag with a
// closing partner, or a void element such as <br>, needs HTML parsing.
// This is a text preservation step, never the sanitizer.
function protectLiteralAngles(text: string): string {
  const typeArguments = lowercaseTypeArguments(text);
  const markup = new Set<number>();
  const implicitParagraphEnds = new Set<number>();
  let paragraph: number | undefined;
  let closedParagraph: number | undefined;
  const pending = new Map<string, { tags: number[]; types: number[] }>();
  for (const match of text.matchAll(/<(\/?)([a-z][\w-]*)(?=[\s/>])/gi)) {
    const [token, slash, name] = match;
    const tag = name.toLowerCase();
    const index = match.index;
    // A comparison or type parameter in a code sample must not consume
    // the closing tag of its surrounding paragraph.
    const inCode =
      pending.get('code')?.tags.length || pending.get('kbd')?.tags.length;
    const key = tag === 'p' && inCode ? 'code:p' : tag;
    const stack = pending.get(key) ?? { tags: [], types: [] };
    if (slash) {
      // Prefer an actual opener to a possible type argument. For example,
      // <I>List<I></i> has just one formatting pair, regardless of case.
      const start = stack.tags.pop() ?? stack.types.pop();
      if (start != null) markup.add(start);
      if (tag === 'code' || tag === 'kbd') pending.delete('code:p');
      if (tag === 'li') paragraph = undefined;
      // Only an adjacent opener at this level can use a just-closed
      // block as evidence of an implicit paragraph.
      if (key === 'p' || /^(div|ol|ul)$/.test(tag)) {
        paragraph = undefined;
        closedParagraph = index + token.length;
      }
      continue;
    }
    const suffix = text.slice(index + token.length);
    if (/^\s+[&|]/.test(suffix)) continue;
    const followsWord = /[\w$]/.test(text[index - 1] ?? '');
    const typeArgument =
      typeArguments.has(index) ||
      (/^[A-Z]/.test(name) &&
        suffix.startsWith('>') &&
        (followsWord ||
          (name === 'P' && beginsArrowSignature(text, index + token.length))));
    if (
      /^(br|hr|wbr)$/.test(tag) ||
      (!typeArgument && /^(img|input|link|meta|source|embed)$/.test(tag))
    ) {
      markup.add(index);
      continue;
    }
    // Infer paragraph boundaries only from plausible HTML openers and
    // adjacent siblings. The explicit matching stack can include comparisons.
    if (!inCode && !typeArgument && /^(?:\s*>|\s+[\w:.-]+\s*=)/.test(suffix)) {
      if (tag === 'p') {
        const adjacent =
          closedParagraph != null &&
          text.slice(closedParagraph, index).trim() === '>';
        if (paragraph != null) markup.add(paragraph);
        const items = pending.get('li')?.tags;
        const item = items?.[items.length - 1];
        const inItem =
          item != null &&
          index - item <= LIST_ITEM_PREFIX_LIMIT &&
          (/^<li\b[^>]*>\s*$/i.test(text.slice(item, index)) ||
            (name === 'p' &&
              markup.has(item) &&
              !/^>\s*<\/(?:li|ul|ol)>/i.test(suffix)));
        if (
          adjacent ||
          inItem ||
          paragraph != null ||
          pending.get('div')?.tags.length
        )
          markup.add(index);
        paragraph = index;
        closedParagraph = undefined;
      } else if (/^(div|ol|ul)$/.test(tag) && paragraph != null) {
        markup.add(paragraph);
        paragraph = undefined;
      } else if (/^(li|rt|rp|rb|rtc)$/.test(tag)) {
        const previous = stack.tags[stack.tags.length - 1];
        const parent =
          tag === 'li'
            ? pending.get('ul')?.tags.length || pending.get('ol')?.tags.length
            : pending.get('ruby')?.tags.length;
        // The export parser only closes a list item if its paragraph
        // has closed. Make that implicit HTML boundary explicit.
        if (
          tag === 'li' &&
          previous != null &&
          paragraph != null &&
          paragraph > previous
        ) {
          if (markup.has(paragraph)) implicitParagraphEnds.add(index);
          paragraph = undefined;
        }
        if (previous != null) markup.add(previous);
        if (previous != null || parent) markup.add(index);
      }
    }
    (typeArgument ? stack.types : stack.tags).push(index);
    pending.set(key, stack);
  }
  return text.replace(/<(?=[a-z])/gi, (_, index: number) => {
    if (implicitParagraphEnds.has(index)) return '</p><';
    return markup.has(index) ? '<' : '&lt;';
  });
}

// Anki renders these fields as HTML. Keep only static formatting, mirroring
// CardText in the web preview. The exporter escapes MCQ options separately.
function safeField(text: string): string {
  return sanitizeHtml(protectLiteralAngles(text), {
    allowedTags: [
      'ruby',
      'rt',
      'rp',
      'rb',
      'rtc',
      'b',
      'strong',
      'i',
      'em',
      'u',
      's',
      'del',
      'sub',
      'sup',
      'code',
      'kbd',
      'mark',
      'small',
      'bdi',
      'br',
      'p',
      'div',
      'ul',
      'ol',
      'li',
    ],
    allowedAttributes: {},
    nonTextTags: [
      'script',
      'style',
      'textarea',
      'option',
      'xmp',
      'svg',
      'math',
      'noscript',
      'template',
      'object',
      'iframe',
      'audio',
      'video',
      'canvas',
      'form',
      'button',
      'select',
    ],
    nestingLimit: 32,
  });
}

function isMcqCard(card: ChatDeckCard): boolean {
  return Array.isArray(card.options) && typeof card.correctIndex === 'number';
}

function randomDeckId(): number {
  const hex = createHash('sha1')
    .update(randomUUID())
    .digest('hex')
    .slice(0, 13);
  return Number.parseInt(hex, 16) % 1e13;
}

const CLOZE_PATTERN = /\{\{c\d+::/;
const CLOZE_OPENER_AT = /\{\{c\d+::/y;
const CLOZE_CLOSER = '}}';
const BLANK_PATTERN = /_{2,}/;

export function looksLikeCloze(front: string): boolean {
  return CLOZE_PATTERN.test(front);
}

// Linear replacement for /\{\{c\d+::([\s\S]*?)\}\}/g: the lazy regex rescans to
// the end of the text from every unclosed opener, which is quadratic.
function replaceClozeSpans(
  text: string,
  replace: (answer: string) => string
): string {
  let result = '';
  let copied = 0;
  let search = 0;
  while (search < text.length) {
    const start = text.indexOf('{{c', search);
    if (start === -1) break;
    CLOZE_OPENER_AT.lastIndex = start;
    if (!CLOZE_OPENER_AT.test(text)) {
      search = start + 1;
      continue;
    }
    const answerStart = CLOZE_OPENER_AT.lastIndex;
    const close = text.indexOf(CLOZE_CLOSER, answerStart);
    if (close === -1) break;
    result +=
      text.slice(copied, start) + replace(text.slice(answerStart, close));
    copied = close + CLOZE_CLOSER.length;
    search = copied;
  }
  return result + text.slice(copied);
}

const MCQ_STEM_BLANK = '_____';

export function stripClozeFromStem(front: string): string {
  return replaceClozeSpans(front, () => MCQ_STEM_BLANK);
}

export function normalizeBasicCard(card: ChatDeckCard): ChatDeckCard {
  if (!looksLikeCloze(card.front)) return card;
  const answers: string[] = [];
  const front = replaceClozeSpans(card.front, (answer) => {
    answers.push(answer.trim());
    return '[...]';
  });
  return { ...card, front, back: answers.join(', ') };
}

export function transformBlankToCloze(card: ChatDeckCard): ChatDeckCard {
  if (CLOZE_PATTERN.test(card.front)) return card;
  if (!BLANK_PATTERN.test(card.front)) return card;
  const trimmedBack = card.back.trim();
  if (trimmedBack.length === 0) return card;
  return {
    front: card.front.replace(BLANK_PATTERN, `{{c1::${trimmedBack}}}`),
    back: '',
  };
}

function expandForTemplate(
  cards: ChatDeckCard[],
  templateSlug: string | null | undefined
): ChatDeckCard[] {
  if (templateSlug !== 'basic-and-reversed') return cards;
  const expanded: ChatDeckCard[] = [];
  for (const card of cards) {
    expanded.push(card);
    if (
      !isMcqCard(card) &&
      !looksLikeCloze(card.front) &&
      card.back.trim().length > 0
    ) {
      expanded.push({ front: card.back, back: card.front, tags: card.tags });
    }
  }
  return expanded;
}

export class ChatDeckUseCase {
  constructor(private readonly usersRepository: UsersRepository) {}

  async execute(input: ChatDeckInput): Promise<Buffer> {
    const { cards, deckName, templateSlug, userId, isPaying } = input;
    const cardCount = cards.length;
    await new CheckMonthlyCardLimitUseCase(this.usersRepository).execute({
      userId,
      candidateCardCount: cardCount,
      isPaying,
    });
    const workspaceDir = path.join(os.tmpdir(), `chat-deck-${randomUUID()}`);
    fs.mkdirSync(workspaceDir, { recursive: true });

    try {
      const forbidCloze = templateForbidsCloze(templateSlug);
      const preparedCards = cards.map((c) => {
        if (isMcqCard(c)) return c;
        const withCloze = transformBlankToCloze(c);
        return forbidCloze ? normalizeBasicCard(withCloze) : withCloze;
      });
      const normalizedCards = expandForTemplate(preparedCards, templateSlug);
      const deckInfo = [
        {
          name: deckName,
          image: '',
          style: buildDeckStyle(new CardOption({})),
          id: randomDeckId(),
          settings: {
            template: 'specialstyle',
            clozeModelName: 'n2a-cloze',
            basicModelName: 'n2a-basic',
            inputModelName: 'n2a-input',
            useNotionId: false,
          },
          cards: normalizedCards.map((c, index) => {
            const base = {
              name: safeField(c.front),
              tags: c.tags ?? [],
              number: index,
              enableInput: false,
              answer: '',
              media: [],
            };
            if (isMcqCard(c)) {
              return {
                ...base,
                back: safeField(c.rationale ?? ''),
                cloze: false,
                mcq: true,
                options: c.options,
                correctIndices: [c.correctIndex],
              };
            }
            return {
              ...base,
              back: safeField(c.back),
              cloze: looksLikeCloze(c.front),
            };
          }),
        },
      ];

      const exporter = new CustomExporter(deckName, workspaceDir);
      exporter.configure(deckInfo as never, { isFree: !isPaying });
      const buffer = await exporter.save();
      await this.usersRepository.incrementCardUsage(userId, cardCount);
      return buffer;
    } finally {
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
  }
}

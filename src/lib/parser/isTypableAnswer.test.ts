import { isTypableAnswer, typableAnswerText } from './isTypableAnswer';
import {
  MAX_IN_PROCESS_TAG_WORK,
  MAX_NESTING_LEVELS,
} from './htmlTooLargeToParse';

const tooDeeplyNestedAnswer = `${'<b>'.repeat(MAX_NESTING_LEVELS)}Lyon${'</b>'.repeat(MAX_NESTING_LEVELS)}`;

describe('isTypableAnswer', () => {
  it('accepts a short plain-text answer', () => {
    expect(isTypableAnswer('予定')).toBe(true);
  });

  it('accepts an answer right at the length limit', () => {
    expect(isTypableAnswer('a'.repeat(40))).toBe(true);
  });

  it('rejects an answer over the length limit', () => {
    expect(isTypableAnswer('a'.repeat(41))).toBe(false);
  });

  it('rejects an empty or whitespace-only answer', () => {
    expect(isTypableAnswer('')).toBe(false);
    expect(isTypableAnswer('   ')).toBe(false);
  });

  it('rejects a multi-line answer', () => {
    expect(isTypableAnswer('line one\nline two')).toBe(false);
  });

  it.each([
    'Prophase<br>Metaphase<br>Anaphase',
    '<p>Lyon<br/>Nice</p>',
    'Lyon<br />Nice',
  ])('rejects a back whose lines are split by <br> (%s)', (back) => {
    expect(isTypableAnswer(back)).toBe(false);
  });

  it('accepts a one-line answer with a trailing <br>', () => {
    expect(isTypableAnswer('Lyon<br>')).toBe(true);
  });

  it('accepts a plain answer wrapped in a single paragraph tag', () => {
    expect(isTypableAnswer('<p>予定</p>')).toBe(true);
  });

  it('rejects an answer with more than one structural element', () => {
    expect(isTypableAnswer('<p>予定</p><p>extra</p>')).toBe(false);
  });

  it('rejects an answer containing a link or image', () => {
    expect(isTypableAnswer('<p>予定 <a href="x">note</a></p>')).toBe(false);
  });

  it('accepts an answer wrapped in inline bold markup', () => {
    expect(isTypableAnswer('<strong>予定</strong>')).toBe(true);
  });

  it('trims surrounding whitespace before checking', () => {
    expect(isTypableAnswer('  予定  ')).toBe(true);
  });

  it('rejects non-string input', () => {
    expect(isTypableAnswer(undefined as unknown as string)).toBe(false);
  });
});

describe('typableAnswerText', () => {
  it('returns the plain text with wrapper tags stripped', () => {
    expect(typableAnswerText('<p>予定</p>')).toBe('予定');
  });

  it('trims surrounding whitespace', () => {
    expect(typableAnswerText('  予定  ')).toBe('予定');
  });
});

describe('isTypableAnswer on an answer nested too deeply', () => {
  it('rejects it', () => {
    expect(isTypableAnswer(tooDeeplyNestedAnswer)).toBe(false);
  });
});

describe('isTypableAnswer on an answer over the tag work limit', () => {
  it('rejects it', () => {
    const spans = MAX_NESTING_LEVELS - 10;
    const strayEndTags = Math.ceil(MAX_IN_PROCESS_TAG_WORK / spans) + 100;
    const answer = `${'<span>'.repeat(spans)}Lyon${'</x>'.repeat(strayEndTags)}`;

    expect(isTypableAnswer(answer)).toBe(false);
  });
});

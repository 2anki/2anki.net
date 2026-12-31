import { describe, it, expect } from 'vitest';
import aiFlashcardGeneratorCopy from './copy/ai-flashcard-generator';

const sentenceNaming = (text: string, needle: RegExp): string =>
  text.split(/(?<=\.)\s+/).find((sentence) => needle.test(sentence)) ?? '';

describe('AI generator no-account sample claim', () => {
  it.each([
    ['subhead', aiFlashcardGeneratorCopy.subhead],
    ['description', aiFlashcardGeneratorCopy.description],
  ])('names no file the sample cannot read in the %s', (_field, text) => {
    const sampleSentence = sentenceNaming(text, /no account/);
    expect(sampleSentence).toMatch(/sample AI cards free/);
    expect(sampleSentence).not.toMatch(/slides|Word|PowerPoint|image/i);
  });
});

import { convertDocxToHTML } from './convertDocxToHTML';
import type { DocxImageMediaSink } from './docxImageMediaSink';
import {
  STUDY_NOTES_FAN_OUT_HTML,
  STUDY_NOTES_HTML,
  studyNotes,
} from '../../../test/fakes/studyNotesDocx';
import {
  QUESTION_ANSWER_PAIRS,
  wordLayouts,
} from '../../../test/fakes/wordQuestionAnswerDocx';

const figureSink: DocxImageMediaSink = { write: () => 'figure.png' };

describe('convertDocxToHTML output', () => {
  it('converts short study notes to the same HTML as before', async () => {
    expect(await convertDocxToHTML(studyNotes(), figureSink)).toBe(
      STUDY_NOTES_HTML
    );
  });

  it('converts short study notes with bullet fan-out to the same HTML as before', async () => {
    expect(
      await convertDocxToHTML(studyNotes(), figureSink, { bulletFanOut: true })
    ).toBe(STUDY_NOTES_FAN_OUT_HTML);
  });

  it('leaves question and answer paragraphs as paragraphs for chat and the census', async () => {
    expect(
      await convertDocxToHTML(wordLayouts.questionThenAnswerParagraphs())
    ).toBe(
      QUESTION_ANSWER_PAIRS.flat()
        .map((line) => `<p>${line}</p>`)
        .join('')
    );
  });
});

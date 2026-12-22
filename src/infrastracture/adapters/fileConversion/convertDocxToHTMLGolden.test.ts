import { createRequire } from 'node:module';

import { convertDocxToHTML } from './convertDocxToHTML';
import {
  readOfficeXmlTree,
  readOfficeXmlWithMammothDom,
} from './officeXmlTreeReader';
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

function xmlModuleOfficeXmlReaderUses(): unknown {
  const officeXmlReader = createRequire(__filename).resolve(
    'mammoth/lib/docx/office-xml-reader'
  );
  return createRequire(officeXmlReader)('../xml');
}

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

  it.each([
    ['a deck upload', figureSink],
    ['a chat attachment', undefined],
  ])(
    'reads the Word XML of %s without building a DOM',
    async (_caller, sink) => {
      const xml = xmlModuleOfficeXmlReaderUses();
      Reflect.set(xml as object, 'readString', readOfficeXmlWithMammothDom);

      await convertDocxToHTML(studyNotes(), sink);

      expect(xml).toHaveProperty('readString', readOfficeXmlTree);
    }
  );
});

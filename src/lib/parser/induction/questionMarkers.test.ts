import {
  answerMarkerLength,
  answerWholeWordMarkerLength,
  answerWordMarkerLength,
  findInlineAnswerWordMarker,
  findTermDefinitionSeparator,
  QUESTION_MARKER_PATTERN,
  ANSWER_MARKER_PATTERN,
  questionMarkerLength,
  questionWordMarkerLength,
  startsWithAnswerMarker,
  startsWithQuestionMarker,
} from './questionMarkers';

describe('question/answer markers', () => {
  it('matches the English Q:/A: pair', () => {
    expect(startsWithQuestionMarker('Q: What is osmosis?')).toBe(true);
    expect(startsWithAnswerMarker('A: Water crossing a membrane.')).toBe(true);
  });

  it('matches the German F:/A: pair', () => {
    expect(startsWithQuestionMarker('F: Was ist Osmose?')).toBe(true);
    expect(startsWithAnswerMarker('A: Wasser durch eine Membran.')).toBe(true);
  });

  it('matches the Russian Cyrillic В:/О: pair', () => {
    expect(startsWithQuestionMarker('В: Что такое осмос?')).toBe(true);
    expect(startsWithAnswerMarker('О: Вода через мембрану.')).toBe(true);
  });

  it('matches the Japanese 問/答 pair with a fullwidth colon', () => {
    expect(startsWithQuestionMarker('問：浸透とは？')).toBe(true);
    expect(startsWithAnswerMarker('答：膜を通る水。')).toBe(true);
  });

  it('does not treat an MCQ option label (Q. / A. / B.) as a marker', () => {
    expect(startsWithQuestionMarker('Q. What is the capital of France?')).toBe(
      false
    );
    expect(startsWithAnswerMarker('A. London')).toBe(false);
    expect(startsWithQuestionMarker('V. Conclusion')).toBe(false);
    expect(startsWithQuestionMarker('P. 42')).toBe(false);
  });

  it('does not treat an ordinary word as a marker', () => {
    expect(startsWithQuestionMarker('Photosynthesis converts light.')).toBe(
      false
    );
    expect(startsWithQuestionMarker('Question the assumptions carefully')).toBe(
      false
    );
    expect(startsWithAnswerMarker('Absorption happens in the gut.')).toBe(
      false
    );
  });

  it('finds a term::definition separator but not one inside cloze braces', () => {
    expect(
      findTermDefinitionSeparator('Osmosis::water crossing a membrane')
    ).toBe(7);
    expect(
      findTermDefinitionSeparator('{{c1::Canberra::city}} was founded in 1913')
    ).toBe(-1);
    expect(
      findTermDefinitionSeparator('Term::{{c1::answer::hint}} definition')
    ).toBe(4);
    expect(findTermDefinitionSeparator('no separator here')).toBe(-1);
  });

  it('reports the length of the matched marker prefix for slicing', () => {
    expect(questionMarkerLength('Q: What is osmosis?')).toBe(3);
    expect(answerMarkerLength('A:  Water.')).toBe(4);
    expect(questionMarkerLength('no marker here')).toBe(0);
  });
});

describe('whole-word and numbered question/answer markers', () => {
  it('keeps the single-letter patterns exactly as they were', () => {
    expect(QUESTION_MARKER_PATTERN.source).toBe(
      '^\\s*(?:Q|F|P|D|V|В|問)\\s*[:：]\\s*'
    );
    expect(ANSWER_MARKER_PATTERN.source).toBe(
      '^\\s*(?:A|R|O|О|答)\\s*[:：]\\s*'
    );
  });

  it.each([
    ['Question: What is osmosis?', 10],
    ['question : What is osmosis?', 11],
    ['Question 1: What is osmosis?', 12],
    ['Question1：What is osmosis?', 10],
    ['Q1: What is osmosis?', 4],
    ['q 12 : What is osmosis?', 7],
    ['Frage: Was ist Osmose?', 7],
    ['Вопрос 2: Что такое осмос?', 10],
    ['問題：浸透とは？', 3],
    ['問１：浸透とは？', 3],
  ])('reads %j as a question marker of length %i', (text, length) => {
    expect(questionWordMarkerLength(text)).toBe(length);
  });

  it.each([
    ['Answer: Water.', 8],
    ['Réponse : De l’eau.', 10],
    ['RÉPONSE: De l’eau.', 9],
    ['Odpowiedź 3: Woda.', 13],
    ['A1: Water.', 4],
    ['Ответ: Вода.', 7],
    ['解答：膜を通る水。', 3],
  ])('reads %j as an answer marker of length %i', (text, length) => {
    expect(answerWordMarkerLength(text)).toBe(length);
  });

  it.each([
    'Q: What is osmosis?',
    'Question. What is osmosis?',
    'Question 1. What is osmosis?',
    'Question 1) What is osmosis?',
    'Questions: what we covered',
    'Questionnaire: fill it in',
    'Q. What is osmosis?',
    'Q1. What is osmosis?',
    'Question - What is osmosis?',
  ])('does not read %j as a whole-word or numbered marker', (text) => {
    expect(questionWordMarkerLength(text)).toBe(0);
  });

  it('does not read a bare single letter as an answer marker here', () => {
    expect(answerWordMarkerLength('A: Water.')).toBe(0);
  });

  it('finds an answer marker later in the same paragraph', () => {
    const text = 'Question: What is osmosis? Answer: Water crossing.';
    expect(findInlineAnswerWordMarker(text, 10)).toEqual({
      start: 27,
      end: 35,
    });
  });

  it('finds an answer marker straight after a question mark', () => {
    expect(findInlineAnswerWordMarker('Q1: Why?A1: Because.', 4)).toEqual({
      start: 8,
      end: 12,
    });
  });

  it('does not find an answer marker inside a word or without a colon', () => {
    expect(findInlineAnswerWordMarker('Question: Reanswer: no', 10)).toBeNull();
    expect(
      findInlineAnswerWordMarker('Question: the answer is', 10)
    ).toBeNull();
    expect(findInlineAnswerWordMarker('Question: cell VA1: no', 10)).toBeNull();
    expect(
      findInlineAnswerWordMarker('Question: vitamin A: no', 10)
    ).toBeNull();
  });

  it.each([
    ['Answer: Water.', 8],
    ['Answer 2: Water.', 10],
    ['Antwort: Wasser.', 9],
    ['A1: Water.', 0],
    ['A4: 210 by 297 mm', 0],
    ['O2: made in the light reactions', 0],
    ['A: Occipital', 0],
  ])('reads %j as a whole-word answer marker of length %i', (text, length) => {
    expect(answerWholeWordMarkerLength(text)).toBe(length);
  });
});

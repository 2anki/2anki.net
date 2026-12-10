export interface PlainTextQuestionPair {
  question: string;
  answer: string[];
}

export const MIN_LISTED_QUESTION_PAIRS = 2;

const QUESTION_LABEL = /^Q:/i;
const ANSWER_LABEL = /^A:/i;
const LIST_MARKER = /^(?:\d{1,3}[.)]|[-*+•])\s/;

function labelText(line: string): string {
  return line.slice(2).trim();
}

function listedQuestion(line: string): string | null {
  if (!line.endsWith('?')) {
    return null;
  }
  const marker = LIST_MARKER.exec(line);
  if (marker == null) {
    return null;
  }
  const question = line.slice(marker[0].length).trim();
  return question.length > 1 ? question : null;
}

class PairCollector {
  readonly pairs: PlainTextQuestionPair[] = [];

  private open: PlainTextQuestionPair | null = null;

  private answering = false;

  start(question: string): void {
    this.close();
    this.open = { question, answer: [] };
    this.answering = false;
  }

  beginAnswer(): void {
    if (this.open != null) {
      this.answering = true;
    }
  }

  isAnswering(): boolean {
    return this.answering;
  }

  addAnswerLine(line: string): void {
    if (this.open == null || !this.answering) {
      return;
    }
    if (line.length === 0) {
      if (this.open.answer.length > 0) {
        this.answering = false;
      }
      return;
    }
    this.open.answer.push(line);
  }

  close(): PlainTextQuestionPair[] {
    if (this.open != null && this.open.answer.length > 0) {
      this.pairs.push(this.open);
    }
    this.open = null;
    this.answering = false;
    return this.pairs;
  }
}

function labelledPairs(lines: string[]): PlainTextQuestionPair[] {
  const collector = new PairCollector();
  for (const line of lines) {
    if (QUESTION_LABEL.test(line)) {
      const question = labelText(line);
      if (question.length > 0) {
        collector.start(question);
      } else {
        collector.close();
      }
    } else if (ANSWER_LABEL.test(line) && !collector.isAnswering()) {
      collector.beginAnswer();
      collector.addAnswerLine(labelText(line));
    } else {
      collector.addAnswerLine(line);
    }
  }
  return collector.close();
}

function listedPairs(lines: string[]): PlainTextQuestionPair[] {
  const collector = new PairCollector();
  for (const line of lines) {
    const question = listedQuestion(line);
    if (question == null) {
      collector.addAnswerLine(line);
    } else {
      collector.start(question);
      collector.beginAnswer();
    }
  }
  const pairs = collector.close();
  return pairs.length >= MIN_LISTED_QUESTION_PAIRS ? pairs : [];
}

export function findPlainTextQuestionPairs(
  contents: string
): PlainTextQuestionPair[] {
  const lines = contents
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim());
  const labelled = labelledPairs(lines);
  return labelled.length > 0 ? labelled : listedPairs(lines);
}

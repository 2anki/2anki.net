export interface PlainTextQuestionPair {
  question: string[];
  answer: string[];
}

const QUESTION_LABEL = /^Q:/i;
const ANSWER_LABEL = /^A:/i;
const MARKDOWN_HEADING = /^#{1,6}(\s|$)/;
const SECOND_OPTION_LABEL = /^b[:)]/i;

type Stage = 'question' | 'awaitingAnswer' | 'answer' | 'outside';

function labelText(line: string): string {
  return line.slice(2).trim();
}

class PairReader {
  readonly pairs: PlainTextQuestionPair[] = [];

  private open: PlainTextQuestionPair | null = null;

  private stage: Stage = 'outside';

  read(line: string, nextNonBlankLine: string): void {
    if (line.length === 0) {
      this.readBlank();
    } else if (MARKDOWN_HEADING.test(line)) {
      this.close();
    } else if (QUESTION_LABEL.test(line)) {
      this.startQuestion(labelText(line));
    } else if (!ANSWER_LABEL.test(line)) {
      this.readText(line);
    } else if (SECOND_OPTION_LABEL.test(nextNonBlankLine)) {
      this.readFirstOption(line);
    } else {
      this.readAnswerLabel(labelText(line));
    }
  }

  finish(): PlainTextQuestionPair[] {
    this.close();
    return this.pairs;
  }

  private readBlank(): void {
    if (this.stage === 'question') {
      this.stage = 'awaitingAnswer';
    } else if (this.stage === 'answer') {
      this.close();
    }
  }

  private startQuestion(text: string): void {
    this.close();
    this.open = { question: text.length > 0 ? [text] : [], answer: [] };
    this.stage = 'question';
  }

  private readAnswerLabel(text: string): void {
    if (this.stage === 'question' || this.stage === 'awaitingAnswer') {
      this.stage = 'answer';
      if (text.length > 0) {
        this.open?.answer.push(text);
      }
    } else {
      this.close();
    }
  }

  private readFirstOption(line: string): void {
    if (this.stage === 'question') {
      this.open?.question.push(line);
    } else {
      this.close();
    }
  }

  private readText(line: string): void {
    if (this.stage === 'question') {
      this.open?.question.push(line);
    } else if (this.stage === 'answer') {
      this.open?.answer.push(line);
    } else {
      this.discard();
    }
  }

  private discard(): void {
    this.open = null;
    this.stage = 'outside';
  }

  private close(): void {
    const pair = this.open;
    if (
      this.stage === 'answer' &&
      pair != null &&
      pair.question.length > 0 &&
      pair.answer.length > 0
    ) {
      this.pairs.push(pair);
    }
    this.discard();
  }
}

export function findPlainTextQuestionPairs(
  contents: string
): PlainTextQuestionPair[] {
  const reader = new PairReader();
  const lines = contents
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim());
  const nextNonBlank = new Array<string>(lines.length);
  let following = '';
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    nextNonBlank[index] = following;
    if (lines[index].length > 0) {
      following = lines[index];
    }
  }
  lines.forEach((line, index) => reader.read(line, nextNonBlank[index]));
  return reader.finish();
}

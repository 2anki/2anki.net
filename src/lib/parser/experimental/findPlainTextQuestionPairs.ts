export interface PlainTextQuestionPair {
  question: string[];
  answer: string[];
}

const QUESTION_LABEL = /^Q:/i;
const ANSWER_LABEL = /^A:/i;
const MARKDOWN_HEADING = /^#{1,6}(\s|$)/;
const MULTIPLE_CHOICE_OPTION = /^(?:[b-h][:.)]|a[.)]|\([a-h]\))/i;

type Stage = 'question' | 'awaitingAnswer' | 'answer' | 'outside';

function labelText(line: string): string {
  return line.slice(2).trim();
}

class PairReader {
  readonly pairs: PlainTextQuestionPair[] = [];

  private open: PlainTextQuestionPair | null = null;

  private stage: Stage = 'outside';

  private answered: PlainTextQuestionPair | null = null;

  private insideQuestionBlock = false;

  private questionBlockHasOptions = false;

  read(line: string): void {
    if (this.insideQuestionBlock && MULTIPLE_CHOICE_OPTION.test(line)) {
      this.questionBlockHasOptions = true;
    }
    if (line.length === 0) {
      this.readBlank();
    } else if (MARKDOWN_HEADING.test(line)) {
      this.endQuestionBlock();
    } else if (QUESTION_LABEL.test(line)) {
      this.startQuestion(labelText(line));
    } else if (ANSWER_LABEL.test(line)) {
      this.readAnswerLabel(labelText(line));
    } else {
      this.readText(line);
    }
  }

  finish(): PlainTextQuestionPair[] {
    this.endQuestionBlock();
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
    this.endQuestionBlock();
    this.open = { question: text.length > 0 ? [text] : [], answer: [] };
    this.stage = 'question';
    this.insideQuestionBlock = true;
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
      this.answered = pair;
    }
    this.discard();
  }

  private endQuestionBlock(): void {
    this.close();
    if (this.answered != null && !this.questionBlockHasOptions) {
      this.pairs.push(this.answered);
    }
    this.answered = null;
    this.insideQuestionBlock = false;
    this.questionBlockHasOptions = false;
  }
}

export function findPlainTextQuestionPairs(
  contents: string
): PlainTextQuestionPair[] {
  const reader = new PairReader();
  for (const line of contents.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    reader.read(line.trim());
  }
  return reader.finish();
}

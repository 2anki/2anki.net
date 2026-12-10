export interface PlainTextQuestionPair {
  question: string[];
  answer: string[];
}

export interface PlainTextQuestionPairs {
  pairs: PlainTextQuestionPair[];
  coversFile: boolean;
}

const QUESTION_LABEL = /^Q:/i;
const ANSWER_LABEL = /^A:/i;
const MARKDOWN_HEADING = /^#{1,6}\s/;

type Stage = 'question' | 'awaitingAnswer' | 'answer' | 'outside';

function labelText(line: string): string {
  return line.slice(2).trim();
}

class PairReader {
  readonly pairs: PlainTextQuestionPair[] = [];

  private open: PlainTextQuestionPair | null = null;

  private stage: Stage = 'outside';

  private linesInPairs = 0;

  private openLineCount = 0;

  private contentLines = 0;

  read(line: string): void {
    if (line.length === 0) {
      this.readBlank();
      return;
    }
    if (!MARKDOWN_HEADING.test(line)) {
      this.contentLines += 1;
    }
    if (QUESTION_LABEL.test(line)) {
      this.startQuestion(labelText(line));
    } else if (ANSWER_LABEL.test(line)) {
      this.readAnswerLabel(labelText(line));
    } else {
      this.readText(line);
    }
  }

  finish(): PlainTextQuestionPairs {
    this.close();
    return {
      pairs: this.pairs,
      coversFile:
        this.pairs.length > 0 && this.linesInPairs === this.contentLines,
    };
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
    this.openLineCount = 1;
    this.stage = 'question';
  }

  private readAnswerLabel(text: string): void {
    if (this.stage === 'question' || this.stage === 'awaitingAnswer') {
      this.stage = 'answer';
      this.openLineCount += 1;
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
      this.openLineCount += 1;
    } else if (this.stage === 'answer') {
      this.open?.answer.push(line);
      this.openLineCount += 1;
    } else {
      this.discard();
    }
  }

  private discard(): void {
    this.open = null;
    this.openLineCount = 0;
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
      this.linesInPairs += this.openLineCount;
    }
    this.discard();
  }
}

export function findPlainTextQuestionPairs(
  contents: string
): PlainTextQuestionPairs {
  const reader = new PairReader();
  for (const line of contents.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    reader.read(line.trim());
  }
  return reader.finish();
}

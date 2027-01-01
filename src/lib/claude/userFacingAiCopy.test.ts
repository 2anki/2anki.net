import {
  CLAUDE_REFUSAL_USER_MESSAGE,
  EMPTY_CONTENT_UPLOAD_MESSAGE,
  EMPTY_CONTENT_USER_MESSAGE,
} from './ClaudeService';
import { aiFileFailedWarning, aiFileFailedWarningText } from './aiFileFailure';
import type { AiFileFailureReason } from './aiFileFailureReasons';
import {
  AI_CREDITS_BUSY_WARNING_TEXT,
  AI_GIFT_BUSY_WARNING_TEXT,
} from './aiCredits/uploadWarning';
import { CLAUDE_PARSE_FAILED_REASON } from '../../usecases/jobs/jobFailureReason';
import supportedOptions from '../../controllers/CardOptionsController/supportedOptions';
import {
  DECK_TOO_LARGE_MESSAGE,
  MARKDOWN_HEURISTIC_WARNING,
} from '../../services/UploadService';
import { en } from '../../services/EmailService/i18n/en';
import { de } from '../../services/EmailService/i18n/de';

const reasonsThatListTheFile: AiFileFailureReason[] = [
  'declined',
  'too_large',
  'no_text',
  'unreadable',
];

const aiCardOption = supportedOptions().find(
  (option) => option.key === 'claude-ai-flashcards'
);

const copyShownToUsers: [string, string][] = [
  ['refusal message', CLAUDE_REFUSAL_USER_MESSAGE],
  ['empty Notion page message', EMPTY_CONTENT_USER_MESSAGE],
  ['empty upload message', EMPTY_CONTENT_UPLOAD_MESSAGE],
  ['unreadable answer reason', CLAUDE_PARSE_FAILED_REASON],
  ['gift busy warning', AI_GIFT_BUSY_WARNING_TEXT],
  ['credits busy warning', AI_CREDITS_BUSY_WARNING_TEXT],
  ['AI card option label', aiCardOption?.label ?? ''],
  ['AI card option description', aiCardOption?.description ?? ''],
  ['Markdown heuristic warning', MARKDOWN_HEURISTIC_WARNING],
  ['deck too large message', DECK_TOO_LARGE_MESSAGE],
  ['English emails', JSON.stringify(en)],
  ['German emails', JSON.stringify(de)],
  ...reasonsThatListTheFile.map((reason): [string, string] => [
    `skipped file line for ${reason}`,
    aiFileFailedWarningText([aiFileFailedWarning('notes.pdf', reason)]) ?? '',
  ]),
];

describe('server copy about AI-written cards', () => {
  it.each(copyShownToUsers)('says AI, not Claude, in the %s', (_, text) => {
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/Claude/);
  });

  it('names the AI in the refusal message', () => {
    expect(CLAUDE_REFUSAL_USER_MESSAGE).toMatch(
      /^The AI declined to make cards from this file\./
    );
  });
});

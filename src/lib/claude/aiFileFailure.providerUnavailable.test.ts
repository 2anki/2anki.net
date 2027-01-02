import {
  aiFileFailedWarning,
  aiFileFailedWarningText,
  aiFileFailures,
} from './aiFileFailure';
import { parseStoredAiFileFailures } from './aiFileFailureReasons';

describe('a file the chosen AI provider refused outright', () => {
  const warning = aiFileFailedWarning('kidney.html', 'provider_unavailable');

  it('is named among the files that made no cards, with the provider as the reason', () => {
    expect(aiFileFailedWarningText([warning])).toBe(
      'No cards from kidney.html: the AI provider you picked is not available right now, so pick another one on your account page and upload it again. The other files are in your deck.'
    );
  });

  it('is kept for My decks', () => {
    const failures = aiFileFailures([warning]);

    expect(failures).toEqual([
      { name: 'kidney.html', reason: 'provider_unavailable' },
    ]);
    expect(parseStoredAiFileFailures(JSON.stringify(failures))).toEqual(
      failures
    );
  });
});

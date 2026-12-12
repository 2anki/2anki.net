import { setupTests } from '../../test/configure-jest';
import {
  baseline,
  checkRecordedRun,
  RUN_TIMEOUT_MS,
} from '../../test/uploadGuidBaselineCheck';

beforeEach(() => setupTests());

const tableRuns = Object.keys(baseline.runs).filter((key) =>
  key.startsWith('table #')
);

describe('toggle titles mixing code, bold, images, <del>, links and nesting match main unless main shipped the typed-answer marker', () => {
  it('covers a title for every mix in the table', () => {
    expect(tableRuns).toHaveLength(baseline.table.length * 2);
  });

  it.each(tableRuns)('%s', checkRecordedRun, RUN_TIMEOUT_MS);
});

import { onTestFinished, vi, type MockInstance } from 'vitest';

import { ConversionProcessPool } from '../../lib/conversionProcessPool';
import { resetConversionPoolForTesting } from '../../lib/conversionPool';
import { createConversionChildHandler } from '../../lib/conversionChildHandler';
import { convertDocxToHTMLWithoutImages } from '../../infrastracture/adapters/fileConversion/convertDocxToHTML';

export type RunTaskSpy = MockInstance<ConversionProcessPool['runTask']>;

const notThisTask = () => Promise.reject(new Error('not a Word task'));

// Stands in for the forked conversion child: the pool never forks, and each
// task runs through the child's own handler in this process.
export function conversionChildInProcess(
  runDocxToHtml: (data: Buffer) => Promise<string> = (data) =>
    convertDocxToHTMLWithoutImages(data)
): RunTaskSpy {
  const handle = createConversionChildHandler({
    runConversion: notThisTask,
    runUpload: notThisTask,
    runDocxToHtml,
  });
  const start = vi
    .spyOn(ConversionProcessPool.prototype, 'start')
    .mockImplementation(() => undefined);
  const runTask = vi
    .spyOn(ConversionProcessPool.prototype, 'runTask')
    .mockImplementation((payload) => handle(payload, () => {}));
  onTestFinished(() => {
    runTask.mockRestore();
    start.mockRestore();
    resetConversionPoolForTesting();
  });
  return runTask;
}

export function crashedConversionChild(): RunTaskSpy {
  return conversionChildInProcess(() =>
    Promise.reject(new Error('the conversion child exited'))
  );
}

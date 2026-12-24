import type { ConversionChildTaskPayload } from './conversionChildProtocol';
import { runInToolLane } from './subprocess/toolLane';

type ConversionPayload = Extract<
  ConversionChildTaskPayload,
  { type: 'conversion' }
>;
type UploadPayload = Extract<ConversionChildTaskPayload, { type: 'upload' }>;

export interface ConversionChildRunners {
  runConversion: (request: ConversionPayload['request']) => Promise<void>;
  runUpload: (
    task: UploadPayload['task'],
    onProgress: (step: string) => void
  ) => Promise<unknown>;
}

// A 'conversion' payload only comes from runConversion, which the pool runs in
// the background lane; an 'upload' payload only from runUploadGeneration, in
// the upload lane. The tool lines take the same lane names as the pool's task
// lines, so the two can be read side by side.
export function createConversionChildHandler(runners: ConversionChildRunners) {
  return async function handle(
    payload: unknown,
    onProgress: (step: string) => void
  ): Promise<unknown> {
    const task = payload as ConversionChildTaskPayload;
    if (task.type === 'conversion') {
      await runInToolLane('background', () =>
        runners.runConversion(task.request)
      );
      return undefined;
    }
    if (task.type === 'upload') {
      return runInToolLane('upload', () =>
        runners.runUpload(task.task, onProgress)
      );
    }
    throw new Error('[conversion-child] unknown task payload type');
  };
}

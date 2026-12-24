import { createConversionChildHandler } from './conversionChildHandler';
import { currentToolLane } from './subprocess/toolLane';
import type { ConversionChildTaskPayload } from './conversionChildProtocol';

function handlerRecordingLanes() {
  const lanes: string[] = [];
  const handle = createConversionChildHandler({
    runConversion: async () => {
      await Promise.resolve();
      lanes.push(currentToolLane());
    },
    runUpload: async () => {
      await Promise.resolve();
      lanes.push(currentToolLane());
      return { ok: true };
    },
  });
  return { handle, lanes };
}

const conversionPayload = {
  type: 'conversion',
  request: {},
} as unknown as ConversionChildTaskPayload;

const uploadPayload = {
  type: 'upload',
  task: {},
} as unknown as ConversionChildTaskPayload;

describe('createConversionChildHandler', () => {
  it('runs a Notion conversion in the background lane and returns nothing', async () => {
    const { handle, lanes } = handlerRecordingLanes();

    await expect(handle(conversionPayload, () => {})).resolves.toBeUndefined();
    expect(lanes).toEqual(['background']);
  });

  it('runs an upload in the upload lane and returns its result', async () => {
    const { handle, lanes } = handlerRecordingLanes();

    await expect(handle(uploadPayload, () => {})).resolves.toEqual({
      ok: true,
    });
    expect(lanes).toEqual(['upload']);
  });

  it('passes progress through to the upload', async () => {
    const steps: string[] = [];
    const handle = createConversionChildHandler({
      runConversion: async () => {},
      runUpload: async (_task, onProgress) => {
        onProgress('building');
        return null;
      },
    });

    await handle(uploadPayload, (step) => steps.push(step));
    expect(steps).toEqual(['building']);
  });

  it('leaves no lane behind once the task has settled', async () => {
    const { handle } = handlerRecordingLanes();

    await handle(uploadPayload, () => {});
    expect(currentToolLane()).toBe('none');
  });

  it('rejects a payload of an unknown type', async () => {
    const { handle } = handlerRecordingLanes();

    await expect(handle({ type: 'other' }, () => {})).rejects.toThrow(
      '[conversion-child] unknown task payload type'
    );
  });
});

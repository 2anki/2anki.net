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
    runDocxToHtml: async (data, rssHeadroomBytes) => {
      await Promise.resolve();
      lanes.push(currentToolLane());
      return `<p>${data.toString('utf8')} ${rssHeadroomBytes}</p>`;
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

const docxHtmlPayload: ConversionChildTaskPayload = {
  type: 'docx-html',
  data: Buffer.from('chat word bytes'),
  maxHtmlChars: 1_000,
  rssHeadroomBytes: 64,
};

describe('createConversionChildHandler', () => {
  it('converts a chat Word document outside any tool lane and returns its HTML', async () => {
    const { handle, lanes } = handlerRecordingLanes();

    await expect(handle(docxHtmlPayload, () => {})).resolves.toBe(
      '<p>chat word bytes 64</p>'
    );
    expect(lanes).toEqual(['none']);
  });

  it("sends back no more of a chat Word document's HTML than the task allows", async () => {
    const handle = createConversionChildHandler({
      runConversion: async () => {},
      runUpload: async () => null,
      runDocxToHtml: async () => 'x'.repeat(5_000),
    });

    await expect(handle(docxHtmlPayload, () => {})).resolves.toBe(
      'x'.repeat(1_000)
    );
  });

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
      runDocxToHtml: async () => '',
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

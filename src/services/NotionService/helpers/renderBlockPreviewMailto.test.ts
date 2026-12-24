import { renderBlockPreview } from './renderBlockPreview';
import { BlockObjectResponse } from '@notionhq/client/build/src/api-endpoints';

function makeBlock(
  type: string,
  data: Record<string, unknown>
): BlockObjectResponse {
  return {
    type,
    [type]: data,
    object: 'block',
    id: 'test-id',
  } as unknown as BlockObjectResponse; // minimal fixture; Notion SDK types require full shape
}

describe('renderBlockPreview — mailto block URLs', () => {
  const urlBlocks: Array<
    [string, (url: string) => BlockObjectResponse, string]
  > = [
    ['bookmark', (url) => makeBlock('bookmark', { url, caption: [] }), ''],
    ['embed', (url) => makeBlock('embed', { url }), 'Embed: '],
    [
      'link_preview',
      (url) => makeBlock('link_preview', { url }),
      'Link preview: ',
    ],
    [
      'external video',
      (url) => makeBlock('video', { type: 'external', external: { url } }),
      'Video: ',
    ],
    [
      'external audio',
      (url) => makeBlock('audio', { type: 'external', external: { url } }),
      'Audio: ',
    ],
    [
      'file audio',
      (url) =>
        makeBlock('audio', { type: 'file', file: { url, expiry_time: '' } }),
      'Audio: ',
    ],
    [
      'external pdf',
      (url) => makeBlock('pdf', { type: 'external', external: { url } }),
      'PDF: ',
    ],
    [
      'external file',
      (url) => makeBlock('file', { type: 'external', external: { url } }),
      'File: ',
    ],
    [
      'file file',
      (url) =>
        makeBlock('file', { type: 'file', file: { url, expiry_time: '' } }),
      'File: ',
    ],
  ];

  it.each(urlBlocks)(
    '%s with a mailto URL renders an anchor',
    (_name, build, label) => {
      expect(renderBlockPreview(build('mailto:a@example.com'))).toBe(
        `<p><a href="mailto:a@example.com" target="_blank" rel="noreferrer">${label}mailto:a@example.com</a></p>`
      );
    }
  );
});

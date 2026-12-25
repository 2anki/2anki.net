import { BlockObjectResponse } from '@notionhq/client/build/src/api-endpoints';
import { renderBlockPreview } from './renderBlockPreview';

const imageBlock = (url: string): BlockObjectResponse =>
  ({
    object: 'block',
    id: 'image-id',
    type: 'image',
    has_children: false,
    image: { caption: [], type: 'external', external: { url } },
  }) as unknown as BlockObjectResponse;

describe('renderBlockPreview — image sources (ops showcase path)', () => {
  it('renders an https image', () => {
    expect(renderBlockPreview(imageBlock('https://example.com/a.png'))).toBe(
      '<figure><img src="https://example.com/a.png" alt="" loading="lazy" /></figure>'
    );
  });

  it.each(['javascript:void(0)', 'data:text/plain,mk'])(
    'renders no image for %s',
    (url) => {
      expect(renderBlockPreview(imageBlock(url))).toBe('');
    }
  );
});

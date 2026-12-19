import { SOURCE_ID_CHUNK_SIZE, sourceIdChunks } from './sourceIdChunks';

describe('sourceIdChunks', () => {
  it('returns no chunks for no ids, so no query runs', () => {
    expect(sourceIdChunks([])).toEqual([]);
  });

  it('drops repeated ids', () => {
    expect(sourceIdChunks(['a', 'b', 'a'])).toEqual([['a', 'b']]);
  });

  it('splits a long list into chunks of the chunk size', () => {
    const ids = Array.from(
      { length: SOURCE_ID_CHUNK_SIZE * 2 + 1 },
      (_v, i) => `block-${i}`
    );

    expect(sourceIdChunks(ids).map((chunk) => chunk.length)).toEqual([
      SOURCE_ID_CHUNK_SIZE,
      SOURCE_ID_CHUNK_SIZE,
      1,
    ]);
  });
});

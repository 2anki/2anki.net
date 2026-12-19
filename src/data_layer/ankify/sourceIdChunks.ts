export const SOURCE_ID_CHUNK_SIZE = 500;

export const sourceIdChunks = (ids: string[]): string[][] => {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let start = 0; start < unique.length; start += SOURCE_ID_CHUNK_SIZE) {
    chunks.push(unique.slice(start, start + SOURCE_ID_CHUNK_SIZE));
  }
  return chunks;
};

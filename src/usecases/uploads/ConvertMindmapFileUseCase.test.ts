import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { convertMindmapFileToApkg } from './ConvertMindmapFileUseCase';

describe('convertMindmapFileToApkg with a Brainstorms JSON upload', () => {
  let outputDir: string;

  beforeEach(() => {
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindmap-shape-'));
  });

  afterEach(() => {
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  async function convertBrainstorms(content: string) {
    return convertMindmapFileToApkg(
      'map.brainstorms.json',
      Buffer.from(content),
      outputDir,
      { isFree: true }
    );
  }

  it.each([
    ['a null node', '{"nodes":[null],"edges":[]}'],
    ['a string node', '{"nodes":["Root"],"edges":[]}'],
  ])(
    'refuses %s with a re-export hint for the node and writes no deck',
    async (_label, content) => {
      await expect(convertBrainstorms(content)).rejects.toThrow(
        "This Brainstorms file has a node 2anki can't read. Export the map again from Brainstorms using the JSON export option, then upload the new file."
      );
      expect(fs.readdirSync(outputDir)).toEqual([]);
    }
  );

  it.each([
    ['a null edge', '{"nodes":[{"id":"1","label":"Root"}],"edges":[null]}'],
    ['a numeric edge', '{"nodes":[],"edges":[7]}'],
  ])(
    'refuses %s with a re-export hint for the connection and writes no deck',
    async (_label, content) => {
      await expect(convertBrainstorms(content)).rejects.toThrow(
        "This Brainstorms file has a connection 2anki can't read. Export the map again from Brainstorms using the JSON export option, then upload the new file."
      );
      expect(fs.readdirSync(outputDir)).toEqual([]);
    }
  );

  it('refuses nodes only under __proto__ as missing its nodes and writes no deck', async () => {
    await expect(
      convertBrainstorms('{"__proto__":{"nodes":[],"edges":[]}}')
    ).rejects.toThrow(
      'This Brainstorms file is missing its nodes. Export the map again from Brainstorms using the JSON export option, then upload the new file.'
    );
    expect(fs.readdirSync(outputDir)).toEqual([]);
  });

  it('refuses a top-level list as not a Brainstorms map and writes no deck', async () => {
    await expect(convertBrainstorms('[]')).rejects.toThrow(
      "This file isn't a Brainstorms map. Export the map again from Brainstorms using the JSON export option, then upload the new file."
    );
    expect(fs.readdirSync(outputDir)).toEqual([]);
  });
});

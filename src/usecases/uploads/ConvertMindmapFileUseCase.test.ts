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
        "This Brainstorms file has a node 2anki can't read. Export it again from Brainstorms using the JSON export option."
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
        "This Brainstorms file has a connection 2anki can't read. Export it again from Brainstorms using the JSON export option."
      );
      expect(fs.readdirSync(outputDir)).toEqual([]);
    }
  );

  it.each([
    ['nodes only under __proto__', '{"__proto__":{"nodes":[],"edges":[]}}'],
    ['a top-level list', '[]'],
  ])(
    'refuses %s with a Brainstorms JSON error and writes no deck',
    async (_label, content) => {
      await expect(convertBrainstorms(content)).rejects.toThrow(
        /^Brainstorms JSON /
      );
      expect(fs.readdirSync(outputDir)).toEqual([]);
    }
  );
});

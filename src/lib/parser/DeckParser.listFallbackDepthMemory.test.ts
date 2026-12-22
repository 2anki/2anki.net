import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const HEAP_MB = 192;

describe('the unclassified list fallback memory', () => {
  let workspaceBase: string;

  beforeAll(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'list-depth-'));
  });

  afterAll(() => {
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  it.each([200, 400])(
    `converts a chain of toggles %i lists deep in a ${HEAP_MB} MB heap`,
    (depth) => {
      const script = `
        const { DeckParser } = require(${JSON.stringify(path.join(__dirname, 'DeckParser.ts'))});
        const CardOption = require(${JSON.stringify(path.join(__dirname, 'Settings', 'CardOption.ts'))}).default;
        const Workspace = require(${JSON.stringify(path.join(__dirname, 'WorkSpace.ts'))}).default;
        const { toggleChainPage } = require(${JSON.stringify(path.join(__dirname, '__fixtures__', 'listFallbackPages.ts'))});
        console.log = () => {};
        console.debug = () => {};
        const workspace = new Workspace(true, 'fs');
        const parser = new DeckParser({
          name: 'Lists.html',
          settings: new CardOption({ ...CardOption.LoadDefaultOptions(), cherry: 'true' }),
          files: [{ name: 'Lists.html', contents: toggleChainPage(${depth}) }],
          noLimits: true,
          workspace,
        });
        parser.writeDeckInfo(workspace).then(
          () => process.stdout.write('CONVERTED ' + parser.payload[0].cards.length),
          (error) => process.stdout.write('FAILED ' + error.message)
        );
      `;

      const child = spawnSync(
        process.execPath,
        [
          `--max-old-space-size=${HEAP_MB}`,
          '--require',
          'tsx/cjs',
          '-e',
          script,
        ],
        {
          encoding: 'utf8',
          timeout: 120000,
          env: {
            ...process.env,
            WORKSPACE_BASE: workspaceBase,
            SKIP_CREATE_DECK: 'true',
          },
        }
      );

      expect(child.signal).toBeNull();
      expect(child.status).toBe(0);
      expect(child.stdout).toBe('CONVERTED 529');
    },
    150000
  );
});

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  longBulletedNotes,
  longLectureNotes,
} from '../../../test/fakes/longWordDocuments';

const HEAP_THAT_THE_DOM_READER_RUNS_OUT_OF_MB = 200;

describe('convertDocxToHTML memory', () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-memory-'));
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['lecture notes with figures', () => longLectureNotes(500)],
    ['bulleted notes with figures', () => longBulletedNotes(5500)],
  ])(
    'converts %s with about 7 MB of body XML in a 200 MB heap',
    (name, build) => {
      const docxPath = path.join(dir, `${name.replaceAll(' ', '-')}.docx`);
      fs.writeFileSync(docxPath, build());
      const script = `
        const fs = require('fs');
        const { convertDocxToHTML } = require(${JSON.stringify(path.join(__dirname, 'convertDocxToHTML.ts'))});
        convertDocxToHTML(fs.readFileSync(${JSON.stringify(docxPath)}), { write: () => 'figure.png' }).then(
          (html) => process.stdout.write('CONVERTED ' + html.length),
          (error) => process.stdout.write('FAILED ' + error.message)
        );
      `;

      const child = spawnSync(
        process.execPath,
        [
          `--max-old-space-size=${HEAP_THAT_THE_DOM_READER_RUNS_OUT_OF_MB}`,
          '--require',
          'tsx/cjs',
          '-e',
          script,
        ],
        { encoding: 'utf8', timeout: 120000 }
      );

      expect(child.signal).toBeNull();
      expect(child.stdout).toMatch(/^CONVERTED \d{7,}$/);
    },
    150000
  );
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Workspace from '../../lib/parser/WorkSpace';
import { liftDecksToParent } from './liftDecksToParent';

describe('liftDecksToParent called for several workspaces at once', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'lift-concurrent-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps every deck when they all have the same name', async () => {
    const parent = { id: 'parent', location: root } as Workspace;
    const sources = ['one', 'two', 'three', 'four', 'five', 'six'];
    const built = sources.map((source) => {
      const location = path.join(root, source);
      fs.mkdirSync(location);
      const apkgPath = path.join(location, 'Biology.apkg');
      fs.writeFileSync(apkgPath, source);
      return { workspace: { id: source, location } as Workspace, apkgPath };
    });

    await Promise.all(
      built.map((deck) => liftDecksToParent(deck.workspace, parent, [deck]))
    );

    expect(built.map((deck) => fs.readFileSync(deck.apkgPath, 'utf8'))).toEqual(
      sources
    );
    expect(
      fs.readdirSync(root).filter((name) => name.endsWith('.apkg'))
    ).toHaveLength(sources.length);
  });
});

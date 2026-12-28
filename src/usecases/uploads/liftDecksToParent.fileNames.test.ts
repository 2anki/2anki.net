import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Workspace from '../../lib/parser/WorkSpace';
import { liftDecksToParent } from './liftDecksToParent';

const LONGEST_NAME_BYTES = 255;

describe('file names liftDecksToParent gives and skips', () => {
  let root: string;
  let parent: Workspace;

  beforeEach(() => {
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'lift-names-'))
    );
    parent = { id: 'parent', location: root } as Workspace;
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function childWith(id: string, deckName: string) {
    const location = path.join(root, id);
    fs.mkdirSync(location);
    const apkgPath = path.join(location, deckName);
    fs.writeFileSync(apkgPath, id);
    return { workspace: { id, location } as Workspace, built: { apkgPath } };
  }

  it.each([
    ['one-byte letters', 'x'.repeat(250), 'x'.repeat(246)],
    ['two-byte letters', 'é'.repeat(125), 'é'.repeat(123)],
    ['three-byte letters', 'a' + '漢'.repeat(83), 'a' + '漢'.repeat(81)],
    ['four-byte emoji', 'ab' + '🦴'.repeat(62), 'ab' + '🦴'.repeat(61)],
  ])(
    'shortens a taken name of %s so the number still fits',
    async (_kind, base, shortened) => {
      const name = `${base}.apkg`;
      const first = childWith('first', name);
      const second = childWith('second', name);

      await liftDecksToParent(first.workspace, parent, [first.built]);
      const lifted = await liftDecksToParent(second.workspace, parent, [
        second.built,
      ]);

      expect(lifted).toEqual([`${shortened} (2).apkg`]);
      expect(Buffer.byteLength(lifted[0])).toBeLessThanOrEqual(
        LONGEST_NAME_BYTES
      );
      expect(second.built.apkgPath).toBe(path.join(root, lifted[0]));
      expect(fs.readFileSync(first.built.apkgPath, 'utf8')).toBe('first');
      expect(fs.readFileSync(second.built.apkgPath, 'utf8')).toBe('second');
    }
  );

  it('takes the next number when the shortened name is taken too', async () => {
    const first = childWith('first', `${'x'.repeat(249)}a.apkg`);
    const second = childWith('second', `${'x'.repeat(249)}a.apkg`);
    const taken = path.join(root, `${'x'.repeat(246)} (2).apkg`);
    fs.writeFileSync(taken, 'taken');

    await liftDecksToParent(first.workspace, parent, [first.built]);
    await liftDecksToParent(second.workspace, parent, [second.built]);

    expect(second.built.apkgPath).toBe(
      path.join(root, `${'x'.repeat(246)} (3).apkg`)
    );
    expect(fs.readFileSync(taken, 'utf8')).toBe('taken');
  });

  it('keeps the deck ending on a file named only .apkg', async () => {
    const first = childWith('first', '.apkg');
    const second = childWith('second', '.apkg');

    await liftDecksToParent(first.workspace, parent, [first.built]);

    expect(
      await liftDecksToParent(second.workspace, parent, [second.built])
    ).toEqual([' (2).apkg']);
  });

  it('leaves a folder and a link that end like a deck where they are', async () => {
    const child = childWith('child', 'Notes.apkg');
    const folder = path.join(child.workspace.location, 'Old.apkg');
    const link = path.join(child.workspace.location, 'Link.apkg');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'femur.png'), 'picture');
    fs.symlinkSync(child.built.apkgPath, link);

    expect(
      await liftDecksToParent(child.workspace, parent, [child.built])
    ).toEqual(['Notes.apkg']);
    expect(fs.readdirSync(child.workspace.location).sort()).toEqual([
      'Link.apkg',
      'Old.apkg',
    ]);
  });

  it('follows a deck moved away and back while another took its name', async () => {
    const first = childWith('first', 'Notes.apkg');
    const away = path.join(root, 'away');
    fs.mkdirSync(away);
    const decksOnly = { id: 'away', location: away } as Workspace;

    await liftDecksToParent(first.workspace, parent, [first.built]);
    await liftDecksToParent(parent, decksOnly, [first.built]);
    expect(first.built.apkgPath).toBe(path.join(away, 'Notes.apkg'));
    fs.writeFileSync(path.join(root, 'Notes.apkg'), 'later');
    await liftDecksToParent(decksOnly, parent, [first.built]);

    expect(first.built.apkgPath).toBe(path.join(root, 'Notes (2).apkg'));
    expect(fs.readFileSync(first.built.apkgPath, 'utf8')).toBe('first');
  });
});

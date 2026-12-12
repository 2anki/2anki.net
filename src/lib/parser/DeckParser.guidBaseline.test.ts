import path from 'node:path';

import { setupTests } from '../../test/configure-jest';
import {
  type BaselineRun,
  FIXTURE_OPTIONS,
  ledgerOf,
  parseUpload,
  shortHash,
  SYNTHETIC_FILES,
  TABLE_IMAGE,
  tableTitles,
} from '../../test/uploadGuidBaseline';
import {
  baseline,
  branch,
  checkRecordedRun,
  fixtures,
  MAIN_ERA_FINGERPRINT,
  mainLedger,
  RUN_TIMEOUT_MS,
  specFor,
  specs,
} from '../../test/uploadGuidBaselineCheck';
import {
  hashSourceKey,
  uploadIdentityFingerprint,
} from '../anki/uploadCardIdentity';
import { extractApkg } from '../../services/ApkgPreviewService/extractApkg';
import { parseCollection } from '../../services/ApkgPreviewService/parseCollection';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const fileRuns = Object.keys(baseline.runs).filter(
  (key) => !key.startsWith('table #')
);

describe(`upload output matches main (${baseline.recordedFrom.slice(0, 12)}) except where main shipped the typed-answer marker in a cloze`, () => {
  it('reads the same inputs the baseline recorded', () => {
    expect(
      Object.fromEntries(
        fixtures.map((file) => [file.name, shortHash(file.contents)])
      )
    ).toEqual(baseline.fixtures);
    expect(tableTitles()).toEqual(baseline.table);
    expect(specs.map((spec) => spec.key).sort()).toEqual(
      Object.keys(baseline.runs).sort()
    );
  });

  it.each(fileRuns)('%s', checkRecordedRun, RUN_TIMEOUT_MS);
});

function synthetic(name: string) {
  const file = SYNTHETIC_FILES.find((candidate) => candidate.name === name);
  if (file == null) throw new Error(`no synthetic file ${name}`);
  return file;
}

function recorded(name: string): BaselineRun {
  return baseline.runs[`${name} :: inputClozeOn`] as BaselineRun;
}

describe('a fixed cloze card on a re-upload with saved guids', () => {
  const options = FIXTURE_OPTIONS.inputClozeOn;

  it('keeps the guid main gave a sibling whose answer was edited, and updates the fixed note in place', async () => {
    const file = synthetic('synthetic-sibling.html');
    const expected = recorded(file.name);
    const savedOnMain = ledgerOf(
      hashSourceKey(file.name),
      expected.cards.map((stored, index) => ({
        key: stored.key,
        guid: stored.first,
        fingerprint:
          index === 0 ? MAIN_ERA_FINGERPRINT : 'the sibling answer before',
      }))
    );

    const reupload = await parseUpload(branch, file, options, savedOnMain);

    expect(reupload.cards.map((card) => card.guid)).toEqual([
      expected.cards[0].first,
      expected.cards[1].first,
    ]);
    expect(reupload.cards[1].guidFront).toBeUndefined();
    expect(reupload.cards[0].mod).toBeGreaterThan(1);
  });

  it('gets a new guid when the file was renamed, and only it does', async () => {
    const file = synthetic('synthetic-sibling.html');
    const expected = recorded(file.name);
    const first = await parseUpload(branch, file, options, {});
    const savedUnderAnotherName = ledgerOf(
      hashSourceKey('an earlier name.html'),
      expected.cards.map((stored, index) => ({
        key: stored.key,
        guid: stored.first,
        fingerprint:
          index === 0
            ? MAIN_ERA_FINGERPRINT
            : uploadIdentityFingerprint(first.cards[index]),
      }))
    );

    const reupload = await parseUpload(
      branch,
      file,
      options,
      savedUnderAnotherName
    );

    expect(reupload.cards[1].guid).toBe(expected.cards[1].first);
    expect(reupload.cards[0].guid).not.toBe(expected.cards[0].first);
    expect(reupload.cards[0].guid).not.toBe(reupload.cards[1].guid);
  });

  it('gets a new guid when other fixed cards shared main’s front, and the hand-typed card keeps its own', async () => {
    const file = synthetic('synthetic-shared-old-front.html');
    const key = `${file.name} :: inputClozeOn`;
    const expected = recorded(file.name);
    const first = await parseUpload(branch, file, options, {});

    const reupload = await parseUpload(
      branch,
      file,
      options,
      mainLedger(specFor(key), expected, first.cards)
    );
    const guids = reupload.cards.map((card) => card.guid);

    expect(first.cards.map((card) => card.guid)).toEqual(
      expected.cards.map((card) => card.first)
    );
    expect(guids[2]).toBe(expected.cards[2].first);
    expect(new Set(guids).size).toBe(3);
    expect(guids.slice(0, 2)).not.toContain(expected.cards[0].first);
    expect(guids.slice(0, 2)).not.toContain(expected.cards[1].first);
  });
});

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

describeWithPython('signed-out .apkg guids match main', () => {
  it.each(SYNTHETIC_FILES.map((file) => ({ name: file.name, file })))(
    '$name',
    async ({ file }) => {
      const workspace = new Workspace(true, 'fs');
      const name = path.basename(file.name);
      const parser = new DeckParser({
        name,
        settings: new CardOption({ cherry: 'false', 'enable-input': 'true' }),
        files: file.withImage
          ? [{ name, contents: file.contents }, TABLE_IMAGE]
          : [{ name, contents: file.contents }],
        noLimits: true,
        workspace,
      });
      const archive = await extractApkg(await parser.build(workspace));
      const notes = parseCollection(archive.collectionBuffer, null).notes;

      expect([...notes.values()].map((note) => note.guid ?? '').sort()).toEqual(
        baseline.anonymousApkgGuids[file.name]
      );
    },
    RUN_TIMEOUT_MS
  );
});

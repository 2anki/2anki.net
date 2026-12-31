import { vi } from 'vitest';

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import CardOption from '../parser/Settings/CardOption';
import Workspace from '../parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';
import type { UploadedFile } from '../storage/types';
import { asReadableUpload } from './readableUpload';

const TERM_LIST =
  'Osmosis: water moving\nDiffusion: particles spreading\nIon: charged atom\n';

const TERM_FACES = [
  { front: 'Osmosis', back: 'water moving' },
  { front: 'Diffusion', back: 'particles spreading' },
  { front: 'Ion', back: 'charged atom' },
];

function upload(originalname: string): UploadedFile {
  return { originalname, size: 10, key: 'k' } as unknown as UploadedFile;
}

beforeEach(() => {
  setupTests();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function facesOf(originalname: string, bytes: Buffer) {
  const { file, contents } = asReadableUpload(upload(originalname), bytes);
  const result = await PrepareDeck({
    name: file.originalname,
    files: [{ name: file.originalname, contents }],
    settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
    noLimits: false,
    workspace: new Workspace(true, 'fs'),
  });
  return {
    name: file.originalname,
    faces: (result?.deck ?? [])
      .flatMap((deck) => deck.cards)
      .map((card) => ({ front: card.name, back: card.back })),
  };
}

describe('asReadableUpload: term lines read as a .txt', () => {
  it('builds an .rtf term list into one card per line', async () => {
    const rtf = Buffer.from(
      '{\\rtf1\\ansi\\deff0 Osmosis: water moving\\par Diffusion: particles spreading\\par Ion: charged atom\\par}',
      'latin1'
    );

    expect(await facesOf('Terms.rtf', rtf)).toEqual({
      name: 'Terms.txt',
      faces: TERM_FACES,
    });
  });

  it.each([
    ['a .text file', 'Terms.text', 'Terms.txt'],
    ['a file with no extension', 'Terms', 'Terms.txt'],
    ['a file with an unknown extension', 'Terms.v2', 'Terms.v2.txt'],
  ])(
    'builds %s sniffed as text into one card per line',
    async (_label, originalname, readAs) => {
      expect(await facesOf(originalname, Buffer.from(TERM_LIST))).toEqual({
        name: readAs,
        faces: TERM_FACES,
      });
    }
  );
});

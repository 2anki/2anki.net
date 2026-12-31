import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import CardOption from './Settings/CardOption';
import Workspace from './WorkSpace';

vi.mock(
  '../../services/observability/instrumentedAxios',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../services/observability/instrumentedAxios')
    >()),
    default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  })
);

beforeEach(() => {
  setupTests();
});

describe('a term line whose back holds a cloze marker', () => {
  it('stays a basic note with the marker as literal text', async () => {
    const result = await PrepareDeck({
      name: 'notes.txt',
      files: [
        {
          name: 'notes.txt',
          contents: Buffer.from('Mito: {{c1::ATP}}\nIon: charged atom'),
        },
      ],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: false,
      workspace: new Workspace(true, 'fs'),
    });

    expect(
      result?.deck[0].cards.map((card) => ({
        front: card.name,
        back: card.back,
        cloze: card.cloze,
      }))
    ).toEqual([
      { front: 'Mito', back: '{{c1::ATP}}', cloze: false },
      { front: 'Ion', back: 'charged atom', cloze: false },
    ]);
  });
});

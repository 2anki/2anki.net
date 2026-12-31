import { render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import TemplatesPage from './TemplatesPage';
import * as templatesApi from '../../lib/backend/templates';
import { NoteTypeStarter } from '../../lib/backend/templates';

function starter(id: string, name: string): NoteTypeStarter {
  return {
    id,
    name,
    description: 'A note type',
    baseType: 'basic',
    noteType: {
      id: 1,
      name: 'Basic',
      type: 0,
      tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' }],
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 },
      ],
      css: '',
    },
    previewData: { Front: 'Question', Back: 'Answer' },
    tags: ['basic'],
  };
}

describe('TemplatesPage with the saved note types request blocked', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists the starter and official note types when the saved note types request is blocked', async () => {
    vi.spyOn(templatesApi, 'getDefaultNoteTypes').mockResolvedValue([
      starter('starter-one', 'Starter One'),
    ]);
    vi.spyOn(templatesApi, 'getOfficialNoteTypes').mockResolvedValue([
      starter('official-one', 'Official One'),
    ]);
    vi.spyOn(templatesApi, 'getUserTemplates').mockRejectedValue(
      new Error('blocked')
    );

    render(
      <HelmetProvider>
        <MemoryRouter>
          <TemplatesPage />
        </MemoryRouter>
      </HelmetProvider>
    );

    expect((await screen.findAllByText('Starter One')).length).toBeGreaterThan(
      0
    );
    expect(screen.getAllByText('Official One').length).toBeGreaterThan(0);
    expect(screen.queryByText(/could not load note types/i)).toBeNull();
  });
});

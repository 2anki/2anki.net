import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import {
  listConversionStarters,
  listEditorStarters,
} from '../../../../src/services/starters';
import * as templatesApi from '../../lib/backend/templates';
import { TemplateLibrary } from './TemplateLibrary';

vi.mock('../../lib/backend/templates', async () => {
  const actual = await vi.importActual<typeof templatesApi>(
    '../../lib/backend/templates'
  );
  return {
    ...actual,
    getDefaultNoteTypes: vi.fn(() => new Promise(() => undefined)),
    getOfficialNoteTypes: vi.fn(() => new Promise(() => undefined)),
    getUserTemplates: vi.fn(() => new Promise(() => undefined)),
  };
});

describe('TemplateLibrary first render', () => {
  it('shows the note type catalog before the API request resolves', () => {
    render(
      <MemoryRouter>
        <TemplateLibrary />
      </MemoryRouter>
    );

    expect(screen.queryByText('Loading starters…')).not.toBeInTheDocument();

    const headings = screen
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);
    expect(headings).toEqual([
      'Community templates',
      'Official 2anki templates',
      'Starter note types',
    ]);

    const listed = [...listConversionStarters(), ...listEditorStarters()];
    expect(listed.length).toBeGreaterThan(0);
    for (const starter of listed) {
      expect(screen.getByText(starter.name)).toBeInTheDocument();
      expect(screen.getByText(starter.description)).toBeInTheDocument();
    }
  });
});

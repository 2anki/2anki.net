import { describe, expect, it } from 'vitest';

import {
  listConversionStarters,
  listEditorStarters,
} from '../../../../src/services/starters';
import galleryNoteTypes from './galleryNoteTypes.json';

const slim = (starter: {
  id: string;
  name: string;
  description: string;
  baseType: string;
  tags: string[];
}) => ({
  id: starter.id,
  name: starter.name,
  description: starter.description,
  baseType: starter.baseType,
  tags: starter.tags,
});

describe('galleryNoteTypes catalog', () => {
  it('matches the API starter catalogs so the first render cannot drift', () => {
    expect(galleryNoteTypes.defaults).toEqual(listEditorStarters().map(slim));
    expect(galleryNoteTypes.official).toEqual(
      listConversionStarters().map(slim)
    );
  });
});

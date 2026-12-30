import { describe, expect, it } from 'vitest';
import { pluralFormsFor } from './pluralForms';

describe('pluralFormsFor', () => {
  it.each([
    ['en', ['one', 'other']],
    ['fr', ['one', 'other']],
    ['pt', ['one', 'other']],
    ['ja', ['other']],
    ['zh', ['other']],
    ['pl', ['few', 'many', 'one', 'other']],
    ['ru', ['few', 'many', 'one', 'other']],
    ['ar', ['few', 'many', 'one', 'two', 'zero', 'other']],
  ] as const)('lists the forms %s copy needs', (language, forms) => {
    expect([...pluralFormsFor(language)].sort()).toEqual([...forms].sort());
  });
});

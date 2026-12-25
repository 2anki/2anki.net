import fs from 'node:fs';
import path from 'node:path';

import { MAX_FORM_FIELDS, multipartCountLimits } from './multipartCountLimits';

const WEB_SETTINGS_SOURCE = path.resolve(
  __dirname,
  '../../../web/src/lib/data_layer/userPreferencesSync.ts'
);
const SAVED_SETTINGS_BEYOND_CARD_OPTIONS = 2;
const UPLOAD_FORM_OWN_FIELDS_ALLOWANCE = 20;

function webCardOptionKeyCount(): number {
  const source = fs.readFileSync(WEB_SETTINGS_SOURCE, 'utf8');
  const block = /CARD_OPTION_KEYS = \[([\s\S]*?)\] as const/.exec(source);
  return [...(block?.[1] ?? '').matchAll(/'[^']+'/g)].length;
}

describe('multipartCountLimits', () => {
  it('caps files at the given count and leaves room for every form field', () => {
    expect(multipartCountLimits(21)).toEqual({
      files: 21,
      fields: MAX_FORM_FIELDS,
      parts: 21 + MAX_FORM_FIELDS,
    });
  });

  it('reads a plausible number of saved card settings from the web app', () => {
    expect(webCardOptionKeyCount()).toBeGreaterThan(40);
  });

  it('keeps the field cap above every field the web upload form sends', () => {
    const largestWebUploadForm =
      webCardOptionKeyCount() +
      SAVED_SETTINGS_BEYOND_CARD_OPTIONS +
      UPLOAD_FORM_OWN_FIELDS_ALLOWANCE;
    expect(largestWebUploadForm).toBeLessThan(MAX_FORM_FIELDS);
  });
});

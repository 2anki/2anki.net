import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';
import { ContactPage } from './ContactPage';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ contactUs: vi.fn() }),
}));

describe('ContactPage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  it('owns one canonical, the contact URL, over a stale prerendered one', () => {
    render(<ContactPage />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/contact/']);
  });
});

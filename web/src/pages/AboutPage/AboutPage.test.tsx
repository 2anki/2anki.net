import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';
import AboutPage from './AboutPage';

describe('AboutPage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  it('owns one canonical, the about URL, over a stale prerendered one', () => {
    render(<AboutPage />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/about/']);
  });
});

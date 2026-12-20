import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';
import SecurityPage from './SecurityPage';

describe('SecurityPage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  it('owns one canonical, the security URL, over a stale prerendered one', () => {
    render(<SecurityPage />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/security/']);
  });
});

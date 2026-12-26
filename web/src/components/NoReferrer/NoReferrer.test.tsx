import { describe, it, expect } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { NoReferrer } from './NoReferrer';

describe('NoReferrer', () => {
  it('sets a no-referrer policy in the document head', async () => {
    render(<NoReferrer />);

    await waitFor(() => {
      expect(
        document.head
          .querySelector('meta[name="referrer"]')
          ?.getAttribute('content')
      ).toBe('no-referrer');
    });
  });
});

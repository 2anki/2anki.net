import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import CloseIcon from './CloseIcon';

describe('CloseIcon', () => {
  it('is decorative and hidden from assistive tech', () => {
    const { container } = render(<CloseIcon />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('honours width and height', () => {
    const { container } = render(<CloseIcon width={10} height={12} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', '10');
    expect(svg).toHaveAttribute('height', '12');
  });
});

import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import ArrowLeftIcon from './ArrowLeftIcon';
import ArrowRightIcon from './ArrowRightIcon';

const baseCss = readFileSync(join(__dirname, '../../styles/base.css'), 'utf8');

describe('directional arrow icons', () => {
  it.each([
    ['ArrowLeftIcon', ArrowLeftIcon],
    ['ArrowRightIcon', ArrowRightIcon],
  ])('marks %s to mirror on right-to-left pages', (_name, Icon) => {
    const { container } = render(<Icon />);
    expect(container.querySelector('svg')).toHaveAttribute('data-rtl-mirror');
  });

  it('mirrors marked drawings horizontally while the page is right-to-left', () => {
    expect(baseCss).toMatch(
      /\[dir='rtl'\] \[data-rtl-mirror\] \{\s*scale: -1 1;\s*\}/
    );
  });
});

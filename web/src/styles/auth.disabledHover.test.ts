import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('disabled sign-in link button', () => {
  it('keeps its resting colour and no shadow on hover', () => {
    const css = readFileSync(resolve(__dirname, 'auth.module.css'), 'utf8');
    const rule = /\.submitButtonLegible:disabled:hover\s*\{([^}]*)\}/.exec(css);

    expect(rule?.[1]).toContain('background: var(--color-primary);');
    expect(rule?.[1]).toContain('box-shadow: none;');
  });
});

import { describe, expect, it } from 'vitest';
import fieldCss from './CardOptionsForm.module.css?raw';

function declarationsOf(selector: string): string {
  const escaped = selector.replaceAll('.', String.raw`\.`);
  const rule = new RegExp(String.raw`(?:^|\n)${escaped}\s*\{([^}]*)\}`);
  return rule.exec(fieldCss)?.[1] ?? '';
}

describe('card options segmented control styles', () => {
  it('wraps its segments onto a new row instead of clipping them', () => {
    expect(declarationsOf('.segmented')).toMatch(/flex-wrap:\s*wrap/);
    expect(declarationsOf('.segment')).not.toMatch(/white-space:\s*nowrap/);
  });

  it('draws the keyboard focus ring inside the rounded, clipped control', () => {
    expect(declarationsOf('.segment:focus-visible')).toMatch(
      /outline-offset:\s*-2px/
    );
  });

  it('marks the selected segment with an accent ring and fill', () => {
    const active = declarationsOf('.segmentActive');
    expect(active).toMatch(
      /box-shadow:\s*inset 0 0 0 1px var\(--color-primary\)/
    );
    expect(active).toMatch(/background:\s*var\(--color-primary-light\)/);
  });

  it('keeps the compact header segments at least 24px tall', () => {
    expect(declarationsOf('.groupHeader .segment')).toMatch(
      /min-height:\s*2rem/
    );
  });

  it('gives every segment a 44px tap target on a phone', () => {
    const phoneRules = fieldCss
      .split('@media')
      .filter((block) => block.trimStart().startsWith('(max-width: 600px)'));
    expect(
      phoneRules.some((block) =>
        /\n\s*\.segment\s*\{[^}]*min-height:\s*2\.75rem/.test(block)
      )
    ).toBe(true);
  });
});

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import AssistantMarkdown from './AssistantMarkdown';

describe('AssistantMarkdown text direction', () => {
  it('lets the prose follow its own script', () => {
    const { container } = render(
      <AssistantMarkdown>{'Hello there'}</AssistantMarkdown>
    );
    expect(container.firstElementChild?.getAttribute('dir')).toBe('auto');
  });

  it('keeps a fenced code block left to right', () => {
    const { container } = render(
      <AssistantMarkdown>{'```js\nconst x = 1;\n```'}</AssistantMarkdown>
    );
    expect(container.querySelector('pre')?.getAttribute('dir')).toBe('ltr');
  });

  it('keeps inline code left to right', () => {
    render(<AssistantMarkdown>{'Run `pnpm test` now'}</AssistantMarkdown>);
    expect(screen.getByText('pnpm test').getAttribute('dir')).toBe('ltr');
  });
});

import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodeEditor } from './CodeEditor';

describe('CodeEditor text direction', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the Monaco shell left to right when workers are available', async () => {
    vi.stubGlobal('Worker', class {});
    render(
      <div dir="rtl">
        <CodeEditor
          language="css"
          value=".card {}"
          onChange={() => undefined}
          ariaLabel="Styling"
        />
      </div>
    );
    const shell = await screen.findByRole('generic', { name: 'Styling' });
    expect(shell.getAttribute('dir')).toBe('ltr');
  });

  it('keeps the editor left to right under a right-to-left page', () => {
    render(
      <div dir="rtl">
        <CodeEditor
          language="html"
          value="<p>{{Front}}</p>"
          onChange={() => undefined}
          ariaLabel="Front template"
        />
      </div>
    );
    expect(screen.getByLabelText('Front template').getAttribute('dir')).toBe(
      'ltr'
    );
  });
});

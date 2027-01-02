import { legalPrerenderFor } from './legalPrerender';

const SHELL = '<html><head></head><body><div id="root"></div></body></html>';

function geminiRow(): string {
  const html =
    legalPrerenderFor('/documentation/reference/privacy', SHELL) ?? '';
  const geminiStart = html.indexOf('<td>Gemini (Google)</td>');
  expect(geminiStart).toBeGreaterThan(-1);
  const fromGemini = html.slice(geminiStart);
  return fromGemini.slice(0, fromGemini.indexOf('</tr>'));
}

describe('the Gemini row of the shipped privacy page', () => {
  it('keeps Google abuse logs for a limited period, not a fixed number of days', () => {
    const row = geminiRow();

    expect(row).toContain('for a limited period to detect abuse');
    expect(row).not.toMatch(/\d+\s*days/i);
  });
});

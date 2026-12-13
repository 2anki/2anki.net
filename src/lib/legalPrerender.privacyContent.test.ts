import { legalPrerenderFor } from './legalPrerender';

const SHELL = '<html><head></head><body><div id="root"></div></body></html>';

describe('legalPrerenderFor with the shipped privacy page', () => {
  it('states that inactive accounts are deleted after the warned date', () => {
    const html = legalPrerenderFor('/documentation/reference/privacy', SHELL);

    expect(html).toContain('names a deletion date at least 14 days away');
  });
});

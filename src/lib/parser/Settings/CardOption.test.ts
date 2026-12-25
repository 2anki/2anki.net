import CardOption from './CardOption';
import { getDefaultUserInstructions } from '../../../infrastracture/adapters/fileConversion/convertPDFToHTML';

describe('CardOption userInstructions', () => {
  it('is undefined when no instructions are posted', () => {
    expect(new CardOption({}).userInstructions).toBeUndefined();
  });

  it('does not fall back to the old PDF-to-HTML default', () => {
    expect(new CardOption({}).userInstructions).not.toBe(
      getDefaultUserInstructions()
    );
  });

  it('treats a stored copy of the old default as empty', () => {
    const option = new CardOption({
      'user-instructions': getDefaultUserInstructions(),
    });
    expect(option.userInstructions).toBeUndefined();
  });

  it('keeps real instructions, trimmed', () => {
    const option = new CardOption({
      'user-instructions': '  Make one card per list item.  ',
    });
    expect(option.userInstructions).toBe('Make one card per list item.');
  });

  it('keeps only the line a user added on top of the old default', () => {
    const option = new CardOption({
      'user-instructions': `${getDefaultUserInstructions()}\nMake a separate card for each list item.`,
    });
    expect(option.userInstructions).toBe(
      'Make a separate card for each list item.'
    );
  });
});

describe('CardOption rescueRule', () => {
  it('is undefined when the option is absent', () => {
    expect(new CardOption({}).rescueRule).toBeUndefined();
  });

  it('reads a known rule from the payload', () => {
    expect(new CardOption({ 'rescue-rule': 'bullets' }).rescueRule).toBe(
      'bullets'
    );
  });

  it('drops a value outside the rule vocabulary', () => {
    expect(new CardOption({ 'rescue-rule': 'toString' }).rescueRule).toBe(
      undefined
    );
  });
});

describe('CardOption codeTheme', () => {
  it('defaults to github when the option is absent', () => {
    const option = new CardOption({});
    expect(option.codeTheme).toBe('github');
  });

  it('reads a known theme from the payload', () => {
    const option = new CardOption({ 'code-theme': 'dracula' });
    expect(option.codeTheme).toBe('dracula');
  });

  it('falls back to github for an unknown theme', () => {
    const option = new CardOption({ 'code-theme': 'not-a-theme' });
    expect(option.codeTheme).toBe('github');
  });

  it('ships code-theme in the default options payload', () => {
    expect(CardOption.LoadDefaultOptions()['code-theme']).toBe('github');
  });
});

describe('CardOption styleChangedAt', () => {
  const NOW_SECONDS = 1793275200;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW_SECONDS * 1000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is 0 when no style change was recorded', () => {
    expect(new CardOption({}).styleChangedAt).toBe(0);
  });

  it('keeps a past change time in whole seconds', () => {
    const option = new CardOption({ 'style-changed-at': '1793000000' });
    expect(option.styleChangedAt).toBe(1793000000);
  });

  it('keeps a change time from a device clock up to a day ahead', () => {
    const option = new CardOption({
      'style-changed-at': String(NOW_SECONDS + 86400),
    });
    expect(option.styleChangedAt).toBe(NOW_SECONDS + 86400);
  });

  it('ignores a change time more than a day ahead of the server', () => {
    const option = new CardOption({
      'style-changed-at': String(NOW_SECONDS + 86401),
    });
    expect(option.styleChangedAt).toBe(0);
  });

  it.each(['', '-5', '1.5', 'soon', '1793000000abc', '1e9', ' 1793000000'])(
    'ignores %j',
    (raw) => {
      const option = new CardOption({ 'style-changed-at': raw });
      expect(option.styleChangedAt).toBe(0);
    }
  );

  it('ignores a value that is not a string', () => {
    const option = new CardOption({
      'style-changed-at': 1793000000 as unknown as string,
    });
    expect(option.styleChangedAt).toBe(0);
  });
});

describe('CardOption downloadPdfs', () => {
  it('defaults to false when the option is absent', () => {
    const option = new CardOption({});
    expect(option.downloadPdfs).toBe(false);
  });

  it('reads true from the payload', () => {
    const option = new CardOption({ 'download-pdfs': 'true' });
    expect(option.downloadPdfs).toBe(true);
  });

  it('ships download-pdfs as false in the default options payload', () => {
    expect(CardOption.LoadDefaultOptions()['download-pdfs']).toBe('false');
  });
});

describe('CardOption pdf-page-range', () => {
  it('leaves pdf-page-range out of the default options payload', () => {
    expect(CardOption.LoadDefaultOptions()).not.toHaveProperty(
      'pdf-page-range'
    );
  });

  it('keeps no page range from a payload that still carries one', () => {
    const option = new CardOption({ 'pdf-page-range': '12-30, 45' });
    expect(option).not.toHaveProperty('pdfPageRange');
  });
});

describe('CardOption groupClozePerToggle', () => {
  it('defaults to false when the option is absent', () => {
    const option = new CardOption({});
    expect(option.groupClozePerToggle).toBe(false);
  });

  it('reads true from the payload', () => {
    const option = new CardOption({ 'group-cloze-per-toggle': 'true' });
    expect(option.groupClozePerToggle).toBe(true);
  });

  it('ships group-cloze-per-toggle as false in the default options payload', () => {
    expect(CardOption.LoadDefaultOptions()['group-cloze-per-toggle']).toBe(
      'false'
    );
  });
});

describe('CardOption pdfFallback', () => {
  it.each([
    [undefined, 'pairs'],
    ['', 'pairs'],
    ['ask', 'ask'],
    ['single', 'single'],
    ['pairs', 'pairs'],
    ['toString', 'pairs'],
    ['SINGLE', 'pairs'],
  ])('reads %s as %s', (raw, expected) => {
    const input: Record<string, string> =
      raw === undefined ? {} : { 'pdf-fallback': raw };
    expect(new CardOption(input).pdfFallback).toBe(expected);
  });
});

describe('CardOption stored note-type templates', () => {
  const basicTemplate = JSON.stringify({
    parent: 'Basic',
    name: 'n2a-basic',
    storageKey: 'n2a-basic',
    front: '{{Front}}',
    back: '{{Back}}',
    styling: '.card {}',
  });

  it('keeps a well-formed template', () => {
    const option = new CardOption({ 'n2a-basic': basicTemplate });
    expect(option.n2aBasic).toMatchObject({
      front: '{{Front}}',
      back: '{{Back}}',
      styling: '.card {}',
    });
  });

  it.each([
    ['malformed JSON', '{"front":'],
    ['null', 'null'],
    ['a number', '5'],
    ['a string', '"n2a-basic"'],
    ['a list', '[]'],
    ['a non-string front', '{"front":1,"back":"b","styling":""}'],
    ['a missing styling', '{"front":"f","back":"b"}'],
    [
      'fields only under __proto__',
      '{"__proto__":{"front":"f","back":"b","styling":""}}',
    ],
  ])('drops %s so the default or custom template applies', (_label, raw) => {
    const option = new CardOption({ 'n2a-basic': raw });
    expect(option.n2aBasic).toBeUndefined();
  });

  it('still reads the later templates when an earlier one is malformed', () => {
    const option = new CardOption({
      'n2a-basic': '{"front":',
      'n2a-cloze': basicTemplate,
    });
    expect(option.n2aBasic).toBeUndefined();
    expect(option.n2aCloze).toMatchObject({ front: '{{Front}}' });
  });
});

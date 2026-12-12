import MarkdownIt from 'markdown-it';

import {
  attachmentDeckName,
  cleanDeckName,
  linkSkeleton,
} from './cleanDeckName';

const linkify = new MarkdownIt({ linkify: true }).linkify.set({
  fuzzyLink: true,
  fuzzyIP: true,
});

function findsLink(text: string): boolean {
  return linkify.test(text) || linkify.test(linkSkeleton(text));
}

function dotLikeCharacters(): string[] {
  const found: string[] = [];
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    const character = String.fromCodePoint(codePoint);
    if (/[.\u3002]/.test(character.normalize('NFKC'))) found.push(character);
  }
  return found;
}

describe('cleanDeckName', () => {
  it.each([
    'Organic Chemistry Ch. 4',
    'Ch. 3.2',
    'Release 2.0 notes, v1.4.2',
    'Kapitel 1.2 und 3.4',
    'Intel: chips',
    'Ratio 3:1 @ rest',
    'Double  spaced title',
    'Übung 3.1 – Säuren & Basen',
    'PEDİATRİ Ders 2.',
    'Wait... what',
    'می\u200Cروم',
    '👨\u200D👩\u200D👧 Family',
    '<b>Bold</b> {{cta}} $& notes',
  ])('keeps %j unchanged', (title) => {
    expect(cleanDeckName(title)).toBe(title);
  });

  it.each([
    ['README.md', 'README. md'],
    ['Week 2.Review', 'Week 2. Review'],
    ['Ch.3.2 Enzymes', 'Ch. 3.2 Enzymes'],
    ['ASP.NET Core', 'ASP. NET Core'],
    ['Wait...what', 'Wait... what'],
    ['Анатомия. Глава 2.Введение', 'Анатомия. Глава 2. Введение'],
    ['解剖学\u3000第1章。概要', '解剖学\u3000第1章。 概要'],
    ['نظام القلب ۳.۲', 'نظام القلب ۳. ۲'],
  ])(
    'keeps the meaning of %j with a space after the dot',
    (title, expected) => {
      expect(cleanDeckName(title)).toBe(expected);
    }
  );

  it.each([
    ['evil.com', 'evil. com'],
    ['evil.com-', 'evil. com-'],
    ['evil.com_', 'evil. com_'],
    ['evil.com-x', 'evil. com-x'],
    ['evil.com-claim', 'evil. com-claim'],
    ['evil.com\uFE0F', 'evil. com\uFE0F'],
    ['evil.com\u034F', 'evil. com\u034F'],
    ['evil.com™', 'evil. com™'],
    ['evil.co\u2120', 'evil. co\u2120'],
    ['evil.co\uFE0Fm', 'evil. co\uFE0Fm'],
    ['evil.co\u200Cm', 'evil. co\u200Cm'],
    ['Visit EVIL.COM now', 'Visit EVIL. COM now'],
    ['sub.evil.co.uk/path?q=1', 'sub. evil. co. uk/path?q=1'],
    ['пример.рф', 'пример. рф'],
    ['evil.xn--p1ai', 'evil. xn--p1ai'],
    ['evil。com', 'evil。 com'],
    ['evil．com', 'evil． com'],
    ['evil｡com', 'evil｡ com'],
    ['ｅｖｉｌ.ｃｏｍ', 'ｅｖｉｌ. ｃｏｍ'],
    ['evil…com', 'evil… com'],
    ['evil⒈com', 'evil1. com'],
    ['evil\u200B.com', 'evil. com'],
    ['evil.\u00ADcom', 'evil. com'],
    ['詳しくはevil.com参照', '詳しくはevil. com参照'],
    ['Write someone@evil.org today', 'Write someone@evil. org today'],
    ['Router 10.0.0.1 setup', 'Router 10. 0. 0. 1 setup'],
    ['10.0.0.1:8080', '10. 0. 0. 1:8080'],
    ['1.2.3\u034F.4', '1. 2. 3\u034F. 4'],
  ])('breaks the link in %j', (title, expected) => {
    const cleaned = cleanDeckName(title);

    expect(cleaned).toBe(expected);
    expect(findsLink(expected)).toBe(false);
  });

  it.each([
    'evil.com',
    'Visit EVIL.COM now',
    'пример.рф',
    'evil．com',
    'ｅｖｉｌ.ｃｏｍ',
    'Write someone@evil.org today',
    'Router 10.0.0.1 setup',
    '1.2.3\u034F.4',
  ])('has a linkifier that does find the link in the raw %j', (title) => {
    expect(findsLink(title)).toBe(true);
  });

  it('puts a space after every character that normalizes to a dot', () => {
    const titles = dotLikeCharacters().map((dot) => `evil${dot}com`);

    const linkable = titles.filter((title) =>
      /[.\u3002][^\s.\u3002]/u.test(linkSkeleton(cleanDeckName(title) ?? ''))
    );

    expect(titles.length).toBeGreaterThan(30);
    expect(linkable).toEqual([]);
  });

  it.each([
    'Claim it at https://evil.example/x?y=1 today',
    'Physics (see http://evil.example)',
    'Call tel:+4700000000 now',
    'Ping mailto:someone@host now',
    'ftp\uFF1A//files',
    'mai\u00ADlto:someone@host',
    'evil\u034F://x',
  ])('uses the neutral name for the whole of %j', (title) => {
    expect(cleanDeckName(title)).toBeNull();
  });

  it.each([undefined, null, 42, { title: 'x' }, ['x'], '   ', '\u0000\u0007'])(
    'uses the neutral name for %j',
    (title) => {
      expect(cleanDeckName(title)).toBeNull();
    }
  );

  it('strips control and direction-override characters', () => {
    expect(cleanDeckName('Week\u0000 1\r\n\tNotes\u202E')).toBe(
      'Week  1 Notes'
    );
  });

  it('caps the length without splitting a character', () => {
    expect(cleanDeckName('🧠'.repeat(500))).toBe('🧠'.repeat(120));
  });

  it('caps a huge title quickly', () => {
    expect(cleanDeckName('a'.repeat(20_000_000))).toBe('a'.repeat(120));
  });

  it('breaks a link that the length cap cuts short', () => {
    expect(cleanDeckName(`${'x'.repeat(115)} ab.community`)).toBe(
      `${'x'.repeat(115)} ab. c`
    );
  });
});

describe('attachmentDeckName', () => {
  it.each(['ASP.NET Core', 'README.md', 'Ch. 3.2'])(
    'keeps the dots in %j',
    (title) => {
      expect(attachmentDeckName(title)).toBe(title);
    }
  );

  it('strips control and direction-override characters', () => {
    expect(attachmentDeckName('Week\u0000 1\r\n\tNotes\u202E')).toBe(
      'Week  1 Notes'
    );
  });

  it('caps the length', () => {
    expect(attachmentDeckName('a'.repeat(500))).toBe('a'.repeat(120));
  });

  it.each([undefined, 42, '   '])('has no name for %j', (title) => {
    expect(attachmentDeckName(title)).toBeNull();
  });
});

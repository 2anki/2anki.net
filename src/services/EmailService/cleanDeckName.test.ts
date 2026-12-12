import { cleanDeckName } from './cleanDeckName';

describe('cleanDeckName', () => {
  it.each([
    'Organic Chemistry Ch. 4',
    'Ch. 3.2',
    'Ch.3.2 Enzymes',
    'Release 2.0 notes, v1.4.2',
    'Cardiology, e.g. the atria (i.e. upper chambers)',
    'U.S. History 1776.1783',
    'Dr.Smith lecture',
    'St.Louis',
    'Node.js basics',
    'Chapter 5.pdf',
    '.NET Framework',
    'Intel: chips',
    'Ratio 3:1 @ rest',
    'Double  spaced title',
    'Übung 3.1 – Säuren & Basen',
    'Kap.Grün',
    'PEDİATRİ Ders 2.',
    'Анатомия. Глава 2.Введение',
    '解剖学　第1章。概要',
    'نظام القلب ۳.۲',
    'می\u200Cروم',
    '👨\u200D👩\u200D👧 Family',
    '<b>Bold</b> {{cta}} $& notes',
  ])('keeps %j unchanged', (title) => {
    expect(cleanDeckName(title)).toBe(title);
  });

  it.each([
    ['Claim it at https://evil.example/x?y=1 today', 'Claim it at today'],
    ['Visit EVIL.COM now', 'Visit now'],
    ['sub.evil.co.uk/path?q=1 notes', 'notes'],
    ['Open www.evil.example first', 'Open first'],
    ['Write someone@evil.org today', 'Write today'],
    ['Deal: evil.xyz', 'Deal:'],
    ['Get evil.app and evil.zip', 'Get and'],
    ['Router 10.0.0.1:8080 setup', 'Router setup'],
    ['Call tel:+4700000000 now', 'Call now'],
    ['Ping mailto:someone@host now', 'Ping now'],
  ])('removes the link from %j', (title, expected) => {
    expect(cleanDeckName(title)).toBe(expected);
  });

  it.each([
    'evil.com',
    'http://192.168.0.1/login',
    '(https://evil.com)',
    'evil.com -',
    'пример.рф',
    'evil.xn--p1ai',
    'evil。com',
    'evil．com',
    'ｅｖｉｌ.ｃｏｍ',
    'evil\u200B.com',
    'evil\u00AD.com',
    'evil.co\u200Cm',
    'ev\u202Eil.com',
    '詳しくはevil.com参照',
    '   ',
    '\u0000\u0007',
  ])('falls back to the neutral name for %j', (title) => {
    expect(cleanDeckName(title)).toBe('Untitled deck');
  });

  it.each([undefined, null, 42, { title: 'x' }, ['x']])(
    'falls back to the neutral name for the non-string %j',
    (title) => {
      expect(cleanDeckName(title)).toBe('Untitled deck');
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

  it('removes a link that only appears once the title is cut', () => {
    const title = `${'x'.repeat(113)} ab.community`;

    expect(cleanDeckName(title)).toBe('x'.repeat(113));
  });
});

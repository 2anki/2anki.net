import { htmlToPlainText } from './htmlToPlainText';

describe('htmlToPlainText', () => {
  it.each([
    [
      'writes only the address for a mailto link labelled with it',
      '<p><a href="mailto:help@example.com">help@example.com</a></p>',
      'help@example.com',
    ],
    [
      'writes only the address when the label is the href without https://',
      '<p><a href="https://example.com">example.com</a></p>',
      'https://example.com',
    ],
    [
      'writes only the address for an image link with no label',
      '<div><a href="https://example.com/video"><img src="a.jpg" alt="Watch" /></a></div>',
      'https://example.com/video',
    ],
    [
      'decodes an escaped ampersand in the href',
      '<p><a href="https://example.com/r?a=1&amp;b=2">Open</a></p>',
      'Open: https://example.com/r?a=1&b=2',
    ],
    [
      'turns line breaks and nested blocks into paragraph breaks',
      '<table><tr><td><div><p>One</p>Two<br />Three</div></td></tr></table>',
      'One\n\nTwo\n\nThree',
    ],
    [
      'brackets the address of a link in the middle of a sentence',
      '<p>Go to <a href="https://example.com/account">your account</a> today.</p>',
      'Go to your account (https://example.com/account) today.',
    ],
    [
      'brackets the address of a link followed by punctuation',
      '<p><a href="https://example.com/a">Your account</a>.</p>',
      'Your account (https://example.com/a).',
    ],
    [
      'writes label and address for a link alone in its block',
      '<p>Hello</p><div> <a href="https://example.com/a">Sign in</a> </div>',
      'Hello\n\nSign in: https://example.com/a',
    ],
    [
      'treats a link between line breaks as standing alone',
      '<p>Intro<br /><a href="https://example.com/u">Unsubscribe</a></p>',
      'Intro\n\nUnsubscribe: https://example.com/u',
    ],
    [
      'separates two adjacent links',
      '<p><a href="https://example.com/a">One</a><a href="https://example.com/b">Two</a></p>',
      'One (https://example.com/a) Two (https://example.com/b)',
    ],
    [
      'ignores raw marker characters around digits in text',
      '<p>Deck \uE00099\uE001 ready. <a href="https://example.com/a">Open</a></p>',
      'Deck 99 ready. Open (https://example.com/a)',
    ],
    [
      'ignores raw marker characters with no digits in text',
      '<p>Deck \uE000\uE001 ready. <a href="https://example.com/a">Open</a></p>',
      'Deck ready. Open (https://example.com/a)',
    ],
    [
      'ignores hex entity markers around digits in text',
      '<p>Deck &#xE000;99&#xE001; ready. <a href="https://example.com/a">Open</a></p>',
      'Deck 99 ready. Open (https://example.com/a)',
    ],
    [
      'ignores decimal entity markers with no digits in text',
      '<p>Deck &#57344;&#57345; ready. <a href="https://example.com/a">Open</a></p>',
      'Deck ready. Open (https://example.com/a)',
    ],
    [
      'does not repeat a link for marker characters that name it',
      '<p>Deck &#xE000;0&#xE001; ready. <a href="https://example.com/a">Open</a></p>',
      'Deck 0 ready. Open (https://example.com/a)',
    ],
  ])('%s', (_name, html, expected) => {
    expect(htmlToPlainText(html)).toBe(expected);
  });
});

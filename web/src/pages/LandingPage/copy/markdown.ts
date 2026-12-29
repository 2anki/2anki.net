import type { LandingCopy, WhatComesAcrossItem } from '../types';

const markdownFidelityProof: WhatComesAcrossItem[] = [
  {
    title: 'Cloze deletions stay clickable',
    body: '{{c1::...}} becomes a real Anki cloze card, not plain text.',
  },
  {
    title: 'Images come across in a .zip',
    body: "Upload the note and its images together in a .zip, and images written as ![](image.png) show on the card. Obsidian's ![[image]] embeds stay as text.",
  },
  {
    title: 'Correct note types',
    body: 'Basic, Cloze, and front/back map to the right Anki note type so import is clean.',
  },
  {
    title: 'Formatting, not symbols',
    body: 'Bold, italic, and lists show as real formatting on the card, not as leftover * or - characters.',
  },
];

const markdownCopy: LandingCopy = {
  relatedLinks: [
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    { label: 'Convert an HTML file to Anki', href: '/convert/html-to-anki/' },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/markdown-to-anki',
  title: 'Markdown to Anki: decks that open clean in Anki | 2anki',
  description:
    'Convert Markdown or Obsidian notes to an Anki deck that opens clean. Code blocks intact, cloze clickable, bullets become cards.',
  h1: 'Turn Markdown notes into Anki cards',
  subhead:
    'Drop a .md file and download a deck. Bullets and Q/A pairs come across.',
  whatComesAcross: markdownFidelityProof,
  faqs: [
    {
      q: 'How are cards made from my Markdown?',
      a: "Each top-level bullet becomes a card front, and everything indented under it becomes the answer. The first line of the file names the deck, so start the file with a # heading. There's a full guide in the docs.",
    },
    {
      q: 'Can I write the cards as Q/A pairs instead of bullets?',
      a: "Yes. Write them as 'Q: question' followed by 'A: answer' on the next line and we'll detect the pattern. Use one style per file: when a file has bullet cards, its Q: and A: lines are not read.",
    },
    {
      q: 'Does it handle code blocks and LaTeX?',
      a: 'Triple-backtick code blocks come across as code inside the card. LaTeX is not converted, so math written as $...$ or $$...$$ shows as plain text in Anki, not as an equation.',
    },
    {
      q: 'What if my file has thousands of bullets?',
      a: 'Every top-level bullet becomes a card. The free plan includes 100 cards a month; a subscription removes the cap. The free upload limit is 100MB; over that, split the file or upload a zip of smaller files.',
    },
  ],
};

export default markdownCopy;

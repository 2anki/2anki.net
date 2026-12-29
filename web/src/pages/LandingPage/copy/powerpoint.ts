import type { LandingCopy } from '../types';

const powerpointCopy: LandingCopy = {
  alternates: [
    { hreflang: 'en', href: 'https://2anki.net/powerpoint-to-anki/' },
    { hreflang: 'de', href: 'https://2anki.net/powerpoint-zu-anki/' },
    { hreflang: 'x-default', href: 'https://2anki.net/powerpoint-to-anki/' },
  ],
  relatedLinks: [
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    {
      label: 'Turn medical lecture slides into Anki cards',
      href: '/anki-from-medical-lecture-slides/',
    },
    {
      label: 'Convert GoodNotes notebooks to Anki',
      href: '/goodnotes-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/powerpoint-to-anki',
  title: 'PowerPoint to Anki: turn slides into flashcards | 2anki',
  description:
    'Upload a .pptx and 2anki turns the text on your slides into an Anki deck. Works with Google Slides exports too.',
  h1: 'Make Anki flashcards from a PowerPoint',
  subhead:
    'Drop a .pptx and 2anki reads the text on your slides and builds an Anki deck you can edit.',
  steps: [
    {
      title: 'Drop your .pptx',
      body: 'A PowerPoint file, or a Google Slides export saved as .pptx.',
    },
    {
      title: '2anki builds your deck',
      body: 'Usually a few seconds. Bigger files take a minute.',
    },
    {
      title: 'Open it in Anki',
      body: 'Double-click the .apkg file. Your cards are ready to study.',
    },
  ],
  formats: [
    'PowerPoint',
    'Notion',
    'PDF',
    'Markdown',
    'HTML',
    'CSV',
    'Word',
    'Quizlet',
  ],
  faqs: [
    {
      q: 'Which slide content becomes a card?',
      a: 'Each slide is one card. The slide title is the front; the bullets, a picture of the slide, and any speaker notes are the back. A slide without a title uses its first line of text as the front. If no slide in the deck has any text, the slides are paired instead: one slide on the front, the next on the back.',
    },
    {
      q: 'Do speaker notes come across?',
      a: "Yes. Speaker notes go on the back of the slide's card, below its bullets and the picture of the slide. You don't need to copy them onto the slide first.",
    },
    {
      q: 'Does it work with slides from Google Slides?',
      a: 'Yes. In Google Slides choose File, then Download, then Microsoft PowerPoint (.pptx). Drop that file here and it converts the same way as a native PowerPoint.',
    },
    {
      q: 'What happens to image-only slides?',
      a: 'When other slides in the deck have text, an image-only slide still becomes its own card, with that picture on the front. Add speaker notes to it if you want an answer on the back. If every slide is an image, the slides are paired: one on the front, the next on the back.',
    },
  ],
};

export default powerpointCopy;

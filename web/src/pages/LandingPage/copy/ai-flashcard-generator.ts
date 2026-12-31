import type { LandingCopy } from '../types';
import { DEFAULT_LANDING_STEPS } from '../landingDefaults';

const aiFlashcardGeneratorCopy: LandingCopy = {
  relatedLinks: [
    {
      label: 'Turn a photo of your notes into cards',
      href: '/convert/photo-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    { label: 'See plans and AI credits', href: '/pricing/' },
  ],
  pathname: '/ai-flashcard-generator',
  homeHero: true,
  title: 'AI flashcard generator: cards from your PDF or notes | 2anki',
  description:
    'Drop a PDF or notes and Claude writes Anki flashcards. With no account, a PDF or text file shows sample AI cards free. The full AI deck comes with a paid plan.',
  h1: 'AI flashcard generator for your PDFs, slides, and notes',
  subhead:
    'Drop a PDF, slides, or notes and Claude writes the cards. With no account, a PDF, Markdown, or text file shows you sample AI cards free. The full AI deck comes with any paid plan, from a Day Pass up.',
  steps: [
    DEFAULT_LANDING_STEPS[0],
    DEFAULT_LANDING_STEPS[1],
    {
      title: 'Study them in Anki',
      body: 'Double-click the .apkg file to open it in Anki. Anki is free on Windows, Mac, Linux, and Android.',
    },
  ],
  faqs: [
    {
      q: 'What does the AI do?',
      a: 'Claude reads the text in your upload and writes question-and-answer cards from it. It works from your file, not from a topic name, so the cards match what you studied. Turn on "Generate flashcards with Claude AI" in the upload options.',
    },
    {
      q: 'Is the AI free?',
      a: 'AI cards from PDFs and notes need a paid plan: a Day Pass, a Week or Semester Pass, or a Pro subscription. Each plan includes AI credits. A free account can turn photos of notes into cards with Photo to Deck, 5 photos a month. Converting a file without AI is free up to 100 cards a month.',
    },
    {
      q: 'Can it make a deck from a topic on its own?',
      a: 'No. Give it your notes, slides or textbook pages and it turns them into cards. With no material there is nothing to check the cards against, so it does not invent them.',
    },
    {
      q: 'Can I write cards in a chat instead?',
      a: 'Yes. On any paid plan, the study chat turns text you paste into cards you can refine before you download the deck.',
    },
  ],
};

export default aiFlashcardGeneratorCopy;

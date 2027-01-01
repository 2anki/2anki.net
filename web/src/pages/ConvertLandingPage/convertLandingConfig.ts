import type { LandingCopy } from '../LandingPage/types';
import { ankiFidelityProof } from '../LandingPage/copy/ankiFidelityProof';
import {
  languageReactorFidelityProof,
  markdownFidelityProof,
  notesAppFidelityProof,
  onenoteFidelityProof,
  plecoFidelityProof,
  spreadsheetFidelityProof,
} from './importFidelityProof';

const notionToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert Notion tables to Anki',
      href: '/convert/notion-tables-to-anki/',
    },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/notion-to-anki',
  canonicalPathname: '/notion-to-anki',
  title: 'Notion to Anki: decks that open clean in Anki | 2anki',
  description:
    'Convert any Notion page to an Anki deck that opens clean. Cloze stays clickable, images render, and toggles become cards. Pick a page, get a .apkg.',
  h1: 'Notion to Anki: turn your notes into flashcards',
  subhead:
    'Connect Notion once, find your page, and get a .apkg deck. Toggles become cards. No add-on, no copy-pasting.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'How do I connect my Notion workspace?',
      a: 'Sign in to 2anki, open the Notion section, and click "Connect to Notion". You choose which pages to share with 2anki, and we only read those.',
    },
    {
      q: 'Which Notion block types become cards?',
      a: 'Toggle blocks are the primary card source: the toggle heading becomes the front, the body becomes the back. Strikethrough text becomes a tag: strike through a line on the page itself to tag every card, or inside a toggle to tag just that card.',
    },
    {
      q: 'Do images and code blocks survive the conversion?',
      a: "Both come across. Images embed in the card, code blocks keep their formatting. If an image can't be downloaded, the card still comes through without it, and the downloads page tells you how many were left out.",
    },
    {
      q: 'Can I re-convert a page after editing it in Notion?',
      a: 'Yes. Convert the page again in 2anki to get a fresh deck with your edits.',
    },
  ],
};

const pdfToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'AI flashcard generator', href: '/ai-flashcard-generator/' },
    {
      label: 'Convert PowerPoint slides to Anki',
      href: '/powerpoint-to-anki/',
    },
    { label: 'Convert an HTML file to Anki', href: '/convert/html-to-anki/' },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/pdf-to-anki',
  canonicalPathname: '/pdf-to-anki',
  title: 'Convert PDF to Anki: flashcards that work in Anki | 2anki',
  description:
    'Convert a lecture PDF, slide export, or textbook chapter into a .apkg deck. Text becomes question-and-answer cards, scanned pages become image cards, and AI mode handles dense chapters.',
  h1: 'Convert PDF to Anki: flashcards from lecture slides and textbook chapters',
  subhead:
    'Drop a lecture PDF, slide export, or textbook chapter and download a .apkg deck. 2anki reads the text into question-and-answer cards, asks what to make when a PDF has no text it can use, and can write cards with AI when the PDF is dense.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'How do text PDFs become cards?',
      a: 'When a PDF is mostly text, 2anki reads it and makes one card per heading. The heading becomes the front and the text under it becomes the back. You get editable text cards you can fix in Anki in seconds, not flattened images.',
    },
    {
      q: 'What about scanned PDFs and slide decks?',
      a: 'A photo scan with no text layer gives 2anki nothing to read, so 2anki asks what the cards should be: "Two pages per card" (page 1 is the front, page 2 the back), "One card per page" (you add the answers in Anki), or, for one file on a paid plan, "Make cards with AI". Slides with little text or a picture on every page get the same question; turn on "Extract text from PDFs" in the card options to make text cards from their text instead. For text cards from a photo scan, add a text layer with OCR in macOS Preview or Adobe Acrobat, then turn on "Extract text from PDFs".',
    },
    {
      q: 'Is there an AI mode for dense chapters?',
      a: 'Yes. When a chapter is wall-to-wall prose with no clean front/back split, the AI flashcard mode reads the content and writes question-and-answer cards for you. They land as basic notes you can edit, tag, and move into a subdeck.',
    },
    {
      q: 'Can I upload a whole textbook?',
      a: 'Yes. Large PDFs work, though big files take longer and create large decks. Free accounts handle PDFs up to 100 MB, and scanned PDFs up to 100 pages; paid plans allow uploads up to about 10 GB and longer scanned PDFs. Uploading one chapter at a time keeps decks easier to review.',
    },
    {
      q: 'What happens to equations and diagrams?',
      a: 'Equations stored as images stay as images. Equations stored as text need MathJax enabled in your Anki card template to render. In image mode, the full page comes across as an image so diagrams stay intact.',
    },
  ],
};

const markdownToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    { label: 'Convert an HTML file to Anki', href: '/convert/html-to-anki/' },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/markdown-to-anki',
  canonicalPathname: '/markdown-to-anki',
  title: 'Markdown to Anki: decks that open clean in Anki | 2anki',
  description:
    'Convert Markdown or Obsidian notes to an Anki deck that opens clean. Code blocks stay intact, cloze stays clickable, and bullets become cards.',
  h1: 'Markdown to Anki: convert .md files and Obsidian notes',
  subhead:
    'Drop a .md file and download a deck. Bullets, Q/A pairs, and code blocks all come across.',
  whatComesAcross: markdownFidelityProof,
  faqs: [
    {
      q: 'How does it turn Markdown into cards?',
      a: 'Each top-level bullet becomes a card front, and everything indented under it becomes the answer. The first line of the file names the deck, so start the file with a # heading.',
    },
    {
      q: 'Can I write Q/A pairs instead of using bullet nesting?',
      a: "Yes. Write 'Q: question' with 'A: answer' on the next line and 2anki finds the pairs. Use one style per file: when a file has bullet cards, its Q: and A: lines are not read.",
    },
    {
      q: 'Does Obsidian-flavoured Markdown work?',
      a: 'Standard Obsidian formatting converts: bullets, headings, bold, italic, and code blocks. Links and embeds like [[note]] and ![[note]] come across as plain text, brackets included.',
    },
    {
      q: 'What about LaTeX and code blocks?',
      a: 'Triple-backtick code blocks come across as code inside the card. LaTeX is not converted, so math written as $...$ or $$...$$ shows as plain text in Anki, not as an equation.',
    },
  ],
};

const csvToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Export an Anki deck to CSV', href: '/convert/apkg-to-csv/' },
    { label: 'Convert an HTML file to Anki', href: '/convert/html-to-anki/' },
    {
      label: 'Move Brainscape flashcards to Anki',
      href: '/convert/brainscape-to-anki/',
    },
    { label: 'Convert Quizlet sets to Anki', href: '/quizlet-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/csv-to-anki',
  title: 'CSV to Anki: spreadsheets to clean Anki decks | 2anki',
  description:
    'Import a CSV or Excel sheet as an Anki deck that opens clean, with correct fields and one row per card.',
  h1: 'CSV to Anki: import spreadsheets as flashcard decks',
  subhead:
    'Drop a .csv file and get a .apkg deck. Column A becomes the front, column B the back, and other columns are left out. Works with Excel exports too.',
  whatComesAcross: spreadsheetFidelityProof,
  faqs: [
    {
      q: 'What format does the CSV need to be in?',
      a: 'Column A is the front and column B is the back. Name the columns front and back, or question and answer, and 2anki maps them by name instead. Other columns are left off the card. A header row with those names is skipped. Any other first row becomes a card you can delete in Anki. UTF-8 encoding works best for accented characters and CJK text.',
    },
    {
      q: 'Can I import an Excel .xlsx file directly?',
      a: 'Yes, upload the .xlsx file and we convert it. Every visible sheet in the workbook is converted into the same deck, and hidden tabs are skipped. A header row whose columns are recognized field names, like front and back or question and answer, is detected and skipped.',
    },
    {
      q: 'How do I name the deck?',
      a: 'The deck name comes from the filename. Rename the file before uploading and the deck will match. You can also rename the deck inside Anki after importing.',
    },
    {
      q: 'Where do tags come from?',
      a: 'A tag column in the CSV is not read. To tag cards, edit them in Anki after import, or paste the deck through Notion, where strikethrough text becomes a tag.',
    },
  ],
};

const htmlToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/html-to-anki',
  title: 'HTML to Anki: web pages to clean Anki decks | 2anki',
  description:
    'Convert an HTML file to an Anki deck that opens clean: images embedded, tables row by row, headings as decks.',
  h1: 'HTML to Anki: turn web pages into flashcard decks',
  subhead:
    'Drop an .html file and download a .apkg deck. Headings, bullets, and tables all come across.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'Where does the HTML come from?',
      a: 'Save a web page from your browser (File → Save As → Webpage, Complete or HTML Only), or export notes from an app that exports HTML. Drop the file here and we convert it.',
    },
    {
      q: 'Which HTML elements become cards?',
      a: 'H1 and H2 headings name decks and subdecks. List items and short paragraphs become card fronts; the next sibling block becomes the back. Tables are converted row by row.',
    },
    {
      q: 'Do inline styles and images survive?',
      a: "Images embedded in the page come across. Most inline styles are stripped. The cards use Anki's own card template styling instead.",
    },
    {
      q: 'Can I use a Notion HTML export?',
      a: 'Yes. If you export a Notion page as HTML (from the Notion desktop app), upload the zip file here and we process the full export including images.',
    },
  ],
};

const apkgToCsv: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    { label: 'Convert Anki notes to Notion', href: '/anki-to-notion/' },
    { label: 'Convert an HTML file to Anki', href: '/convert/html-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/apkg-to-csv',
  title: 'Anki deck to CSV: export cards to a spreadsheet | 2anki',
  description:
    'Upload an .apkg file and download a CSV with every card. Edit in Excel or Google Sheets, then import back into Anki.',
  h1: 'Anki deck to CSV: export cards to a spreadsheet',
  subhead:
    'Drop an .apkg file and download a CSV. Every card front, back, and tag in one spreadsheet you can edit.',
  // This page runs the opposite direction to the rest of the site: a deck goes
  // in and a spreadsheet comes out. The shared steps and format list describe
  // building a deck, so without these overrides the page tells visitors to drop
  // a Notion export and open an .apkg it never makes.
  steps: [
    {
      title: 'Choose your .apkg',
      body: 'Any Anki deck file, your own or one you downloaded.',
    },
    {
      title: '2anki reads every card',
      body: 'Fronts, backs, and tags, including cloze markup.',
    },
    {
      title: 'Open the CSV',
      body: 'Excel, Google Sheets, or any spreadsheet app.',
    },
  ],
  formats: ['.apkg in', 'CSV out'],
  faqs: [
    {
      q: 'Why would I export to CSV?',
      a: "To bulk-edit cards in a spreadsheet, share the deck content with someone who doesn't use Anki, or migrate cards to another tool. The CSV is plain text, so any spreadsheet app opens it.",
    },
    {
      q: 'What columns does the CSV have?',
      a: 'Front, Back, and Tags at minimum. Cloze deletion cards export with the full cloze markup intact so you can re-import them later.',
    },
    {
      q: 'Can I edit the CSV and import it back into Anki?',
      a: "Yes. Edit in Excel or Google Sheets, save as CSV, and import using Anki's built-in File → Import. Match the note type and field order when importing.",
    },
    {
      q: 'Does it work with shared and downloaded decks?',
      a: 'Any .apkg file works, whether you made it yourself, downloaded it from AnkiWeb, or got it from someone else. We read the file; there is no connection to AnkiWeb.',
    },
  ],
};

const notionTablesToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    {
      label: 'Convert Notion toggles to Anki',
      href: '/convert/notion-toggles-to-anki/',
    },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/notion-tables-to-anki',
  title: 'Notion tables to Anki: one row, one card | 2anki',
  description:
    'Convert a Notion table into Anki flashcards. Column 1 becomes the front, column 2 becomes the back. Download a .apkg deck.',
  h1: 'Notion tables to Anki: one row, one card',
  subhead:
    'Drop your Notion export here, or connect Notion and pick the page with your table. Column 1 becomes the front, column 2 becomes the back.',
  faqs: [
    {
      q: 'What if my table has more than two columns?',
      a: 'Columns 3 and beyond show up on the back of the card as a small inline table, below the main answer. Use it for example sentences, mnemonics, or notes.',
    },
    {
      q: 'Does the header row become a card?',
      a: 'If Notion\'s "header row" toggle is on for that table, we skip it. Otherwise the first row becomes a card like the rest. You can delete it in Anki.',
    },
    {
      q: 'Can I keep using toggles too?',
      a: 'Yes. Tables, toggles, and headings can all source cards from the same page. The Rules page lets you turn each one on or off.',
    },
    {
      q: 'Will images inside cells convert?',
      a: 'Not yet. Image-in-cell support is on the roadmap. For now, cells with only an image render as empty; cells with text + image keep the text.',
    },
  ],
};

const notionTogglesToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    {
      label: 'Convert Notion tables to Anki',
      href: '/convert/notion-tables-to-anki/',
    },
    {
      label: 'Convert a Notion export to Anki',
      href: '/convert/notion-export-to-anki/',
    },
    {
      label: 'Which Notion blocks convert',
      href: '/documentation/cards/notion-blocks/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/notion-toggles-to-anki',
  title: 'Notion toggles to Anki: toggle lists into cards | 2anki',
  description:
    'Turn Notion toggle lists into Anki flashcards. The toggle heading becomes the front, the content inside becomes the back. Pick a page, get a .apkg.',
  h1: 'Notion toggles to Anki: one toggle, one card',
  subhead:
    'Write your notes as toggles in Notion. The heading becomes the front, the hidden content becomes the back. Connect, pick a page, get a .apkg.',
  steps: [
    {
      title: 'Write toggles in Notion',
      body: 'Each toggle is a card: the heading is the question, the content inside is the answer. Group toggles under subpages to split them into subdecks.',
    },
    {
      title: 'Connect and pick the page',
      body: 'Connect Notion once, find the page in 2anki, and convert it.',
    },
    {
      title: 'Open it in Anki',
      body: 'Double-click the .apkg. Front and back cards, ready to review.',
    },
  ],
  formats: ['Notion page', 'Notion HTML export'],
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'How does a toggle become a card?',
      a: 'The toggle heading is the front of the card and everything inside the toggle is the back. One toggle makes one card.',
    },
    {
      q: 'Can nested toggles become subdecks?',
      a: 'No. A toggle nested inside another folds into the parent card answer. To split cards into subdecks, put them on separate subpages, which do become subdecks.',
    },
    {
      q: 'Do toggle headings (H1, H2, H3) work the same?',
      a: 'A toggle heading with its own content makes one card, heading on the front. A toggle heading that holds other toggles makes one card per inner toggle instead of one large card.',
    },
    {
      q: 'How do I make a cloze card from a toggle?',
      a: 'Wrap the answer in inline code in the toggle heading, or write {{c1::...}} there, and you get a real Anki cloze card. Reading a cloze from the toggle content is a separate option that is off by default.',
    },
    {
      q: 'Do I have to use toggles?',
      a: 'No. Tables and headings can also source cards from the same page. Turn each one on or off from the Rules page.',
    },
  ],
};

const notionExportToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    {
      label: 'Convert Notion toggles to Anki',
      href: '/convert/notion-toggles-to-anki/',
    },
    { label: 'Convert an HTML file to Anki', href: '/convert/html-to-anki/' },
    {
      label: 'Keep decks in sync with Notion',
      href: '/answers/notion-to-anki-sync/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/notion-export-to-anki',
  title: 'Notion export to Anki: .zip or HTML into a deck | 2anki',
  description:
    'Exported a Notion page as a .zip or HTML? Upload it and get an Anki deck, no connection needed. Toggles become cards, images embed, cloze stays clickable.',
  h1: 'Notion export to Anki: upload a .zip, get a deck',
  subhead:
    'Already exported your Notion page? Drop the .zip or HTML file and download a .apkg. No connection, no reformatting.',
  steps: [
    {
      title: 'Export from Notion',
      body: 'Open the … menu, choose Export, and pick HTML with subpages. Notion gives you a .zip.',
    },
    {
      title: 'Upload the .zip',
      body: 'Drop it on the upload page. Images and subpages inside the export come along.',
    },
    {
      title: 'Open it in Anki',
      body: 'Double-click the .apkg. Your cards are ready to study.',
    },
  ],
  formats: ['.zip (HTML export)', 'HTML'],
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'Do I need to connect Notion to convert an export?',
      a: 'No. The export path works without a connection: you already have the file. Connecting Notion lets you skip the export: find the page in 2anki and convert it from your workspace.',
    },
    {
      q: 'How do I export a Notion page as HTML?',
      a: 'Open the page, click the … menu in the top-right, choose Export, set the format to HTML, and include subpages. Notion builds a .zip you upload here.',
    },
    {
      q: 'Do images and subpages survive the export?',
      a: 'Yes. An HTML export bundles images and every included subpage, so the deck keeps them. Each subpage becomes its own subdeck.',
    },
    {
      q: 'Can I upload a Markdown or CSV export instead?',
      a: 'You can, but HTML is the most faithful. Markdown works too, since nested bullets become front and back, but some Notion formatting does not carry over, and a CSV export drops embedded images. Use the Markdown or CSV converters if that is all you have.',
    },
  ],
};

const brainscapeToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Move StudyStack flashcards to Anki',
      href: '/convert/studystack-to-anki/',
    },
    { label: 'Move Zorbi flashcards to Anki', href: '/convert/zorbi-to-anki/' },
    { label: 'Convert Quizlet sets to Anki', href: '/quizlet-to-anki/' },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/brainscape-to-anki',
  title: 'Brainscape to Anki: move your flashcards to Anki | 2anki',
  description:
    'Move your Brainscape flashcards to Anki. Export your deck as a CSV, upload it here, and download a .apkg deck that opens clean.',
  h1: 'Move your Brainscape flashcards to Anki',
  subhead:
    'Export your Brainscape deck as CSV, drop it here, get a .apkg deck that opens clean in Anki.',
  whatComesAcross: spreadsheetFidelityProof,
  faqs: [
    {
      q: 'How do I get a CSV out of Brainscape?',
      a: 'Open the deck you own, click the deck options menu, and pick Export. Brainscape has historically gated export behind a Pro plan, so confirm in your account before you rely on it.',
    },
    {
      q: 'Does this work for decks I did not make?',
      a: 'No. Brainscape only lets you export decks you own. Copy the cards into a deck on your own account first, then export that one.',
    },
    {
      q: 'What gets carried across?',
      a: 'Whatever sits in the CSV columns. Brainscape exports the question and answer text by default. Those become the card front and back. Any other columns are left off the card.',
    },
    {
      q: 'Do images come across?',
      a: "No. Brainscape's CSV export is text-only. Images and audio stay in Brainscape. Re-add any visuals in Anki after import, or paste the image link if the CSV captured one.",
    },
  ],
};

const lingvistToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Move Pleco flashcards to Anki', href: '/convert/pleco-to-anki/' },
    {
      label: 'Move Language Reactor saves to Anki',
      href: '/convert/language-reactor-to-anki/',
    },
    { label: 'Move Zorbi flashcards to Anki', href: '/convert/zorbi-to-anki/' },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/lingvist-to-anki',
  title: 'Lingvist to Anki: move your flashcards to Anki | 2anki',
  description:
    'Move your Lingvist flashcards to Anki. Export your vocabulary as a CSV, upload it here, and download a .apkg deck that opens clean.',
  h1: 'Move your Lingvist flashcards to Anki',
  subhead:
    'Export your Lingvist vocabulary as a CSV, drop it here, and get a .apkg deck. Your words and translations come across as basic cards.',
  whatComesAcross: spreadsheetFidelityProof,
  faqs: [
    {
      q: 'How do I export from Lingvist?',
      a: 'Lingvist offers an account-data download. Search Lingvist\'s help center at help.lingvist.com for "data export" to find the current path. The download includes a CSV of your vocabulary that you can upload here.',
    },
    {
      q: 'Which columns does Lingvist export?',
      a: 'The CSV typically has the target word in one column and the translation in another. Column A becomes the card front, column B becomes the back.',
    },
    {
      q: 'Will my progress and statistics transfer?',
      a: 'Card content transfers: the word and translation. Lingvist progress data stays in Lingvist. Anki will schedule the imported cards from scratch using its own spaced repetition algorithm.',
    },
    {
      q: 'Can I keep using Lingvist and Anki together?',
      a: 'Yes. Export again any time to get an updated deck with your newest vocabulary. Re-import into Anki to add the new cards.',
    },
  ],
};

const studystackToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Move Brainscape flashcards to Anki',
      href: '/convert/brainscape-to-anki/',
    },
    { label: 'Move Zorbi flashcards to Anki', href: '/convert/zorbi-to-anki/' },
    { label: 'Convert Quizlet sets to Anki', href: '/quizlet-to-anki/' },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/studystack-to-anki',
  title: 'StudyStack to Anki: move your flashcards to Anki | 2anki',
  description:
    'Move your StudyStack flashcards to Anki. Export your stack as a CSV or text file, upload it here, and download a .apkg deck.',
  h1: 'Move your StudyStack flashcards to Anki',
  subhead:
    'Export your StudyStack as a CSV, drop it here, and get a .apkg deck. Terms and definitions become basic cards ready to review in Anki.',
  whatComesAcross: spreadsheetFidelityProof,
  faqs: [
    {
      q: 'How do I export from StudyStack?',
      a: "Open your stack on studystack.com and look for the export or download option in the stack's menu. The exported file should contain your terms and definitions, ready to upload here.",
    },
    {
      q: 'What format does the exported file use?',
      a: 'StudyStack exports a two-column file with the term in the first column and the definition in the second. That maps directly to card front and back.',
    },
    {
      q: 'Do images and audio come across?',
      a: 'Plain text and simple HTML in your cards transfers. Images attached inside StudyStack cards are not included in the CSV export.',
    },
    {
      q: 'How many cards can I import?',
      a: 'Free 2anki accounts convert up to 100 cards per month. That is the 2anki limit, not a StudyStack restriction. Pro removes the cap; see the pricing page.',
    },
  ],
};

const plecoToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Move Lingvist flashcards to Anki',
      href: '/convert/lingvist-to-anki/',
    },
    {
      label: 'Move Language Reactor saves to Anki',
      href: '/convert/language-reactor-to-anki/',
    },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    {
      label: 'Build Japanese Anki cards from Notion',
      href: '/anki-for-japanese/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/pleco-to-anki',
  title: 'Pleco to Anki: move your flashcards to Anki | 2anki',
  description:
    'Move your Pleco flashcards to Anki. Export your userdict as a .txt file, upload it here, and download a .apkg deck with your Chinese vocabulary.',
  h1: 'Move your Pleco flashcards to Anki',
  subhead:
    'Export your Pleco userdict as a .txt file, drop it here, and get a .apkg deck. Hanzi, pinyin, and definitions come across as basic cards.',
  whatComesAcross: plecoFidelityProof,
  faqs: [
    {
      q: 'Which Pleco export format works?',
      a: 'The tab-separated .txt userdict export works through our CSV pipeline. The XML userdict export does not. It carries Pleco-specific scheduling and category metadata we do not parse. Export as .txt and you are set.',
    },
    {
      q: 'How do I export the .txt file from Pleco?',
      a: 'In the Pleco app, open the flashcards module, go to Import/Export, choose Export Cards, and select the text file format. Save the file to your device, then upload it here.',
    },
    {
      q: 'Will hanzi, pinyin, and definitions all come across?',
      a: 'Yes. Each row in the .txt export becomes one card: hanzi on the front, pinyin and the English definition on the back. Tone marks and traditional or simplified characters are preserved.',
    },
    {
      q: 'Will my SRS progress and custom categories transfer?',
      a: 'Card content transfers: the words and definitions. Pleco review history, scheduling, and custom categories stay in Pleco; Anki schedules the imported cards from scratch with its own algorithm.',
    },
  ],
};

const zorbiToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Move Brainscape flashcards to Anki',
      href: '/convert/brainscape-to-anki/',
    },
    {
      label: 'Move StudyStack flashcards to Anki',
      href: '/convert/studystack-to-anki/',
    },
    { label: 'Convert Quizlet sets to Anki', href: '/quizlet-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/zorbi-to-anki',
  title: 'Zorbi to Anki: move your flashcards to Anki | 2anki',
  description:
    'Move your Zorbi flashcards to Anki. Export your deck as a CSV, upload it here, and download a .apkg deck that opens clean.',
  h1: 'Move your Zorbi flashcards to Anki',
  subhead:
    'Export your Zorbi deck as a CSV, drop it here, and get a .apkg deck. Questions and answers become basic Anki cards.',
  whatComesAcross: spreadsheetFidelityProof,
  faqs: [
    {
      q: 'How do I export from Zorbi?',
      a: "Open your deck on zorbi.com and look for the export option in the deck menu. Download the CSV and upload it here. If you can't find the export option, check Zorbi's help docs for the current path.",
    },
    {
      q: 'Do cloze deletions transfer?',
      a: 'Not as cloze cards. 2anki reads the CSV as basic front and back cards, so {{c1::...}} markup shows as plain text. Switch those notes to the Cloze note type in Anki after import.',
    },
    {
      q: 'Will my review history carry over?',
      a: 'Card content transfers: the question and answer. Review history and scheduling data stays in Zorbi. Anki reschedules imported cards from the beginning.',
    },
    {
      q: 'Can I import a Zorbi deck shared by someone else?',
      a: "Yes, if you have access to export the shared deck. Download the CSV from Zorbi, then upload it here. The deck name comes from the filename, so rename it before uploading if you'd like a different name.",
    },
  ],
};

const languageReactorToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Move Lingvist flashcards to Anki',
      href: '/convert/lingvist-to-anki/',
    },
    { label: 'Move Pleco flashcards to Anki', href: '/convert/pleco-to-anki/' },
    {
      label: 'Convert EPUB highlights to Anki',
      href: '/convert/epub-to-anki/',
    },
    {
      label: 'Anki for Japanese: JLPT, kanji, vocab',
      href: '/anki-for-japanese/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/language-reactor-to-anki',
  title: 'Language Reactor to Anki: move your saved phrases to Anki | 2anki',
  description:
    'Move your Language Reactor saves to Anki. Export the zip from Language Reactor, upload it here, and download a .apkg deck of text cards, one per saved phrase.',
  h1: 'Move your Language Reactor saves to Anki',
  subhead:
    'Drop the export zip from Language Reactor. Each saved phrase becomes a text card in a clean .apkg you can study on any device.',
  whatComesAcross: languageReactorFidelityProof,
  faqs: [
    {
      q: 'How do I export from Language Reactor?',
      a: 'Open the Language Reactor extension, go to your saved phrases, and use the Export option to download a ZIP. The ZIP contains a CSV of your phrases together with the images and audio captured from the source video and subtitles.',
    },
    {
      q: 'What ends up on the cards?',
      a: 'Each row of the CSV in the ZIP becomes one card. Column A is the front and column B the back. Other columns, such as a context sentence, are left off the card.',
    },
    {
      q: 'Do the images and audio come across?',
      a: 'No. 2anki reads the CSV in the ZIP and leaves the image and audio files out, so the cards hold text only. Add audio or images in Anki after import if you want them.',
    },
    {
      q: 'Can I keep the context sentence?',
      a: 'Yes. Open the CSV, put the context in column B next to the translation, and upload the CSV. Everything in column B lands on the back of the card.',
    },
  ],
};

const epubToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert Kindle highlights to Anki',
      href: '/convert/kindle-to-anki/',
    },
    {
      label: 'Move Language Reactor saves to Anki',
      href: '/convert/language-reactor-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/epub-to-anki',
  title: 'EPUB highlights to Anki: turn ebook highlights into cards | 2anki',
  description:
    'Turn the passages you highlighted in a DRM-free EPUB into an Anki deck. Upload the file and get a .apkg with each highlight on a card and the book and author on the back.',
  h1: 'EPUB highlights to Anki: from ebook highlights to cards',
  subhead:
    'Drop a DRM-free .epub and download a .apkg. Each passage you highlighted becomes a card, with the book title and author on the back.',
  faqs: [
    {
      q: 'Which EPUB files work?',
      a: 'DRM-free EPUBs, the kind from Project Gutenberg, Standard Ebooks, or a publisher who sells unlocked files. DRM-locked files can’t be opened; use a DRM-free copy instead.',
    },
    {
      q: 'How does an ebook become flashcards?',
      a: 'Each passage you highlighted in the ebook becomes one card, with the highlight on the front and the book title and author on the back so you remember where it came from.',
    },
    {
      q: 'Where does the deck name come from?',
      a: 'From the book’s title if the EPUB carries one, otherwise the filename. Rename the file before uploading if you want a cleaner fallback name in Anki.',
    },
    {
      q: 'Can I keep using EPUB and Kindle highlights together?',
      a: 'Yes. Convert an EPUB for the passages you highlighted in a DRM-free book, and upload a Kindle My Clippings.txt for the highlights you marked on a Kindle. Both produce a deck you study in Anki.',
    },
  ],
};

const kindleToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert EPUB highlights to Anki',
      href: '/convert/epub-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/kindle-to-anki',
  title: 'Kindle highlights to Anki: My Clippings.txt to a deck | 2anki',
  description:
    'Turn your Kindle My Clippings.txt into an Anki deck. Copy the file off your Kindle, upload it, and get a .apkg with each highlight and note on a card and the book and author on the back.',
  h1: 'Kindle highlights to Anki: from My Clippings.txt to a deck',
  subhead:
    'Copy My Clippings.txt off your Kindle, drop it here, and download a .apkg. Each passage you highlighted, and any note you typed, becomes a card.',
  faqs: [
    {
      q: 'Where do I find My Clippings.txt?',
      a: 'Connect your Kindle to your computer by USB. Open the device in your file browser, go to the documents folder, and copy My Clippings.txt. That single file holds every highlight, note, and bookmark across all your books.',
    },
    {
      q: 'What becomes a card?',
      a: 'Every highlight and note becomes one card, with the passage on the front and the book title and author on the back. Bookmarks are skipped. You review exactly what you marked while reading.',
    },
    {
      q: 'Which Kindle languages are recognized?',
      a: 'Kindles set to English, German, Spanish, or French. 2anki reads the highlight and note markers in those four languages; a Kindle set to another language may not be picked up.',
    },
    {
      q: 'Can I upload highlights from several books at once?',
      a: 'Yes. My Clippings.txt spans every book on the device, so one upload turns all your highlights into one deck, with a subdeck for each book.',
    },
  ],
};

const excelToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    {
      label: 'Convert Notion tables to Anki',
      href: '/convert/notion-tables-to-anki/',
    },
    {
      label: 'Word to Anki: a step-by-step guide',
      href: '/answers/word-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/excel-to-anki',
  title: 'Excel to Anki: turn a spreadsheet into cards | 2anki',
  description:
    'Upload an .xlsx spreadsheet and download an Anki deck. Each row becomes a card: one column front, one column back. No add-on, no copy-paste.',
  h1: 'Excel to Anki: turn a spreadsheet into flashcards',
  subhead:
    'Drop an .xlsx file and download a .apkg deck. Each row becomes a card: first column front, second column back.',
  whatComesAcross: spreadsheetFidelityProof,
  faqs: [
    {
      q: 'How do I turn an Excel spreadsheet into Anki cards?',
      a: 'Save your sheet as an .xlsx file with one column for the front of the card and one for the back, upload it here, and download the .apkg deck. Open the deck in Anki to review. No add-on or copy-paste needed.',
    },
    {
      q: 'Which column becomes the front of the card?',
      a: 'The first column is the front, the second column is the back. Name the header cells front and back, or question and answer, and 2anki skips that row and maps the columns by name. Any other first row becomes a card you can delete in Anki.',
    },
    {
      q: 'Do images or cell formatting carry over from Excel?',
      a: 'No. Text converts cleanly, including line breaks inside a cell, but embedded images, charts, colors, fonts, and formulas are dropped. A formula cell exports as its text result. For cards with images, use the HTML or Notion upload path.',
    },
    {
      q: 'My workbook has several tabs: will all of them convert?',
      a: 'Yes. Every visible sheet converts into the same deck, so you can keep all your tabs in one file. Hidden tabs, like lookup tables and helper sheets, are skipped.',
    },
    {
      q: 'What if my file is a .csv instead of an .xlsx?',
      a: 'Use the CSV to Anki path. It follows the same two-column layout, first column front and second column back. Both .csv and .xlsx are supported upload formats.',
    },
  ],
};

const wordToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Word to Anki: a step-by-step guide',
      href: '/answers/word-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/word-to-anki',
  title: 'Word to Anki: convert a .docx to flashcards | 2anki',
  description:
    'Upload a Word .docx and download an Anki deck. Headings become card fronts, the text under them becomes the back. No add-on required.',
  h1: 'Word to Anki: convert a Word document into flashcards',
  subhead:
    'Upload a .docx and download a .apkg deck. Headings become card fronts, the text beneath becomes the back. No add-on.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'Do I need an Anki add-on to convert a Word document?',
      a: 'No. The conversion runs on 2anki, not in Anki. You upload the .docx and download a .apkg file, then import that into Anki the normal way. Nothing to install in Anki itself.',
    },
    {
      q: 'What in my document becomes the front of the card?',
      a: 'Headings. Each heading (H1 through H6) starts a new card and becomes its front; the paragraphs and images beneath it, up to the next heading, become the back. A list under a heading, or 4 or more short paragraphs, becomes one card per item instead, with the heading on each front. A list item with its own list nested under it is the front instead, and the nested list is the back. If your notes have no headings, add them where each card should begin.',
    },
    {
      q: 'Can I convert a Google Doc to Anki this way?',
      a: 'Yes. In Google Docs choose File → Download → Microsoft Word (.docx), then upload that file. Docs export cleanly to .docx, so the same heading-to-card behaviour applies.',
    },
    {
      q: "Why won't my .docx upload?",
      a: 'The most common cause is a file renamed from another format rather than exported as a real .docx, for example a .pages or old .doc file given a .docx extension. Open it in Word or Google Docs and re-save or re-download as .docx, then upload again.',
    },
    {
      q: 'Do images and formatting survive the conversion?',
      a: 'Bold, italic, bullet and numbered lists, and embedded images all come across. Images are bundled into the deck so they render on the card rather than linking out. Equations stored as text need MathJax enabled in your Anki template to display.',
    },
  ],
};

const obsidianToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Obsidian to Anki: a step-by-step guide',
      href: '/answers/obsidian-to-anki/',
    },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/obsidian-to-anki',
  title: 'Obsidian to Anki: export notes to a deck | 2anki',
  description:
    'Convert Obsidian Markdown notes into an Anki .apkg deck without a plugin. Upload a note or a vault export and download cards that open clean.',
  h1: 'Obsidian to Anki: turn your vault notes into flashcards',
  subhead:
    'Upload a Markdown note or a zipped vault folder and download a .apkg deck. No plugin, no code pasted into your notes.',
  whatComesAcross: markdownFidelityProof,
  faqs: [
    {
      q: 'Can I convert Obsidian notes to Anki without a plugin?',
      a: 'Yes. Obsidian notes are plain Markdown, so you upload the .md file or a zipped folder to 2anki and download a .apkg deck. Nothing is installed in Obsidian and no code is pasted into your notes.',
    },
    {
      q: 'How does 2anki decide what becomes a card?',
      a: "Two patterns. A top-level bullet becomes the front and everything indented under it becomes the back. Or write 'Q: question' with 'A: answer' on the next line. Use one pattern per note: when a note has bullet cards, its Q: and A: lines are not read.",
    },
    {
      q: 'Can I convert my whole vault at once?',
      a: "Zip a folder from your vault and upload the .zip. Each note becomes its own deck, named from the note's first line, so start each note with a # heading. Uploading a folder at a time keeps the resulting decks easier to review than one giant export.",
    },
    {
      q: 'What happens to wikilinks and block embeds?',
      a: 'They come across as plain text, brackets included: [[wikilinks]] and ![[block embeds]] are not followed or turned into links. Bullets, headings, bold, italic, and code blocks convert normally.',
    },
    {
      q: 'Does LaTeX from my notes render in Anki?',
      a: 'No. LaTeX is not converted, so math written as $...$ or $$...$$ shows as plain text in Anki, not as an equation.',
    },
  ],
};

const IMAGE_STEPS: LandingCopy['steps'] = [
  {
    title: 'Pick a photo or screenshot',
    body: 'One page per image, flat and evenly lit. JPEG, PNG, WebP, GIF, or HEIC, up to 10 MB.',
  },
  {
    title: 'AI drafts the cards',
    body: 'Photo to Deck reads the image and writes question-and-answer cards. You check each one before download.',
  },
  {
    title: 'Open it in Anki',
    body: 'Double-click the .apkg file. Your cards are ready to study.',
  },
];

const IMAGE_FORMATS: LandingCopy['formats'] = [
  'JPEG',
  'PNG',
  'WebP',
  'GIF',
  'HEIC',
];

const photoToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Handwritten notes to Anki: a guide',
      href: '/answers/handwritten-notes-to-anki/',
    },
    {
      label: 'Image occlusion in Anki: a guide',
      href: '/answers/image-occlusion-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    { label: 'AI flashcard generator', href: '/ai-flashcard-generator/' },
  ],
  pathname: '/convert/photo-to-anki',
  steps: IMAGE_STEPS,
  formats: IMAGE_FORMATS,
  title: 'Photo to Anki: snap notes into flashcards | 2anki',
  description:
    'Upload a photo of your notes or a textbook page and get an Anki deck. AI reads the image and writes question-and-answer cards you can edit.',
  h1: 'Photo to Anki: turn a picture of your notes into flashcards',
  subhead:
    'Upload a photo of your notes or a textbook page. AI reads the image and drafts question-and-answer cards you review before download.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'Can it read my handwriting?',
      a: 'Legible handwriting reads well. The clearer the writing and the better the lighting, the fewer corrections you make at the review step. Every card is shown before download, so you catch any misread word before it lands in your deck.',
    },
    {
      q: 'What photo formats can I upload?',
      a: 'JPEG, PNG, WebP, GIF, and HEIC/HEIF (the format an iPhone shoots by default), up to 10 MB per photo. You can take the photo with your camera or pick one from your library.',
    },
    {
      q: 'Do I get to check the cards before they go into Anki?',
      a: "Yes. AI reads the photo and drafts the cards, then shows every card for review. Fix a misread word, cut a card you don't want, and keep the rest before you download the APKG file.",
    },
    {
      q: 'How many photos can I turn into cards?',
      a: 'Add several photos at once: one per page, or a few pages of the same topic in one go. The free plan covers 5 photos a month. Paid plans include a monthly AI credit allowance for photos.',
    },
    {
      q: 'I have the notes as a PDF, not a photo. What then?',
      a: 'Use PDF to Anki instead. It reads a whole chapter in one upload, which is faster than photographing each page. Photo to Anki is for pictures: handwritten notes, a single textbook page, or a lecture slide you snapped.',
    },
  ],
};

const googleSlidesToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert PowerPoint slides to Anki',
      href: '/powerpoint-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    {
      label: 'Anki from medical lecture slides',
      href: '/anki-from-medical-lecture-slides/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/google-slides-to-anki',
  title: 'Google Slides to Anki: slides into cards | 2anki',
  description:
    'Download Google Slides as a .pptx, upload it, and get an Anki deck. Each slide becomes a card: the title on the front, the bullets and speaker notes on the back.',
  h1: 'Google Slides to Anki: turn a lecture deck into flashcards',
  subhead:
    'Download your Slides deck as a .pptx, upload it, and download a .apkg. Each slide becomes a card, with its title on the front and its bullets and speaker notes on the back.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'Can I convert Google Slides to Anki directly, without exporting?',
      a: 'Not directly. In Google Slides choose File, then Download, then Microsoft PowerPoint (.pptx), and upload that file. 2anki turns each slide into a card. A PDF export also works, but it leaves out your speaker notes.',
    },
    {
      q: 'How does 2anki decide the front and back of each card?',
      a: 'Each slide is one card. The slide title is the front; the bullets, a picture of the slide, and any speaker notes are the back. A slide without a title uses its first line of text as the front, and a slide that is only a picture shows that picture on the front.',
    },
    {
      q: 'Will images and diagrams from my slides come through?',
      a: 'Yes. Every card carries a picture of its slide, so charts, diagrams, and images look the way they do in Slides.',
    },
    {
      q: 'What file do I get back, and how do I open it?',
      a: 'You download an Anki .apkg file. Double-click it to import into Anki desktop, or open it in AnkiMobile or AnkiDroid. The whole lecture lands as a deck of cards.',
    },
    {
      q: 'My slides are in PowerPoint, not Google Slides. Does that work?',
      a: 'Yes. Use the PowerPoint to Anki page for .pptx files. The result is the same: one card per slide, downloadable as an Anki deck.',
    },
  ],
};

const screenshotToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Turn a photo of your notes into Anki cards',
      href: '/convert/photo-to-anki/',
    },
    {
      label: 'Image occlusion in Anki: a guide',
      href: '/answers/image-occlusion-anki/',
    },
    { label: 'AI flashcard generator', href: '/ai-flashcard-generator/' },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
  ],
  pathname: '/convert/screenshot-to-anki',
  steps: IMAGE_STEPS,
  formats: IMAGE_FORMATS,
  title: 'Screenshot to Anki: clip to flashcards | 2anki',
  description:
    'Upload a screenshot of a slide, chart, or page and get an Anki card. AI reads the image and writes a question and answer you can edit.',
  h1: 'Screenshot to Anki: turn a captured slide into flashcards',
  subhead:
    'Upload a screenshot of a slide, chart, or page. AI reads the image and writes a question and answer you can edit.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'Screenshot vs photo: which page do I want?',
      a: 'A screenshot is a digital capture: a slide, a webpage, a PDF on your screen. A photo is taken with your camera: a textbook page, a whiteboard, handwritten notes. Both work here; the camera path lives on the photo to Anki page.',
    },
    {
      q: 'Do I have to retype anything?',
      a: 'No. The AI reads the text in the image and writes the card. You edit only what you want to change.',
    },
    {
      q: 'Can I hide part of a diagram instead of a plain question and answer?',
      a: 'For labelled diagrams where you want to blank out one region at a time, use image occlusion in Anki.',
    },
    {
      q: 'What if the card comes out wrong?',
      a: 'Edit it before downloading. The question and answer are text fields, so rewrite them, and re-upload a cleaner crop if the AI misread the image.',
    },
    {
      q: 'Is it free?',
      a: 'You can convert on the free plan up to the monthly card limit. Heavier use and larger uploads are covered by a subscription.',
    },
  ],
};

const googleSheetsToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert an Excel spreadsheet to Anki',
      href: '/convert/excel-to-anki/',
    },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    {
      label: 'Convert Notion tables to Anki',
      href: '/convert/notion-tables-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/google-sheets-to-anki',
  title: 'Google Sheets to Anki: rows into cards | 2anki',
  description:
    'Download a Google Sheet as .csv or .xlsx, upload it, and get an Anki deck. Each row becomes a card. Pick which columns are front and back.',
  h1: 'Google Sheets to Anki: turn spreadsheet rows into flashcards',
  subhead:
    'Download your sheet as .csv or .xlsx, upload it, and download a .apkg deck. Each row becomes a card, columns you pick.',
  whatComesAcross: spreadsheetFidelityProof,
  faqs: [
    {
      q: 'Do I need a Google Sheets add-on or plugin?',
      a: "No. You export the sheet as a .csv or .xlsx from the built-in File → Download menu and upload that file. There's nothing to install in Sheets or in Anki.",
    },
    {
      q: 'Which export format should I choose, .csv or .xlsx?',
      a: "Either works. .csv is the simplest: plain text, one row per card. Choose .xlsx if your sheet already has the columns arranged the way you want and you'd rather keep the spreadsheet structure. Both land as the same deck.",
    },
    {
      q: 'Can I pick which columns become the front and back?',
      a: 'Yes. Name the header cells front and back, or question and answer, and 2anki maps them by name in any order. Otherwise column A is the front and column B the back. Other columns are left off the card.',
    },
    {
      q: 'Does each row really become one card?',
      a: 'Yes. One row in, one card out, so a 200-row vocabulary sheet makes 200 cards. The free plan includes 100 cards a month; a subscription removes the cap.',
    },
    {
      q: 'Can I convert an Excel file the same way?',
      a: 'Yes. The .xlsx path is identical whether the file came from Google Sheets or Excel.',
    },
  ],
};

const txtToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    {
      label: 'Convert a CSV or Excel sheet to Anki',
      href: '/convert/csv-to-anki/',
    },
    {
      label: 'Lecture notes to Anki: a guide',
      href: '/answers/lecture-notes-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/txt-to-anki',
  title: 'Text file to Anki: .txt into flashcards | 2anki',
  description:
    'Upload a plain text or Markdown file and download an Anki deck. Question-and-answer lines become cards you can edit in Anki in seconds.',
  h1: 'Text file to Anki: turn a plain .txt list into flashcards',
  subhead:
    "Upload a plain .txt or .md file and download a .apkg deck. Each line with a term and its meaning becomes a card, like 'Mitochondria - the powerhouse of the cell'. A line of prose with no separator makes no card.",
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'How should I format each line in the .txt file?',
      a: "Put the term and its meaning on one line, with a separator between them: ' - ' or ' = ' (a space on each side), a Tab, a colon and a space, a double colon (::), a full-width colon (：), or an en or em dash with a space on each side. For example: 'Mitochondria - the powerhouse of the cell' or 'Mitochondria: the powerhouse of the cell'. Each line becomes one card. Use the same separator on every line. With ::, a colon, a full-width colon or an en or em dash, the term can be up to 80 characters, and most lines in the file need to be term lines. With a Tab, most lines in the file need a Tab.",
    },
    {
      q: 'Can I write questions and answers instead?',
      a: "Yes. Start the question with 'Q:' and put its answer on the next line, starting with 'A:'. One question and one answer make one card. If your file already converts today, it converts the same way. Otherwise, text outside a question and its answer is left out, and a question 2anki can't read for sure is skipped instead of guessed at.",
    },
    {
      q: 'Will plain paragraphs of notes become cards?',
      a: "No. A card needs a line with a term, a separator and its meaning, or a Q: and A: pair. A line of prose with no separator is skipped instead of becoming a blank card. In a file that is mostly paragraphs, a line split by a Tab, ::, a colon, a full-width colon (：) or an en or em dash makes no card, but a line with ' - ' or ' = ' still does. If you have running notes, rewrite them as one term and its meaning per line.",
    },
    {
      q: 'Can I make cloze deletion cards from a text file?',
      a: 'Yes. Wrap a word in backticks, like `photosynthesis`, or leave a blank as ___, and that line converts to a cloze card instead of a front/back card.',
    },
    {
      q: 'What names the deck?',
      a: "The filename. 'Spanish Verbs.txt' becomes a deck called Spanish Verbs. If the file starts with a Markdown heading, that heading is used instead.",
    },
    {
      q: 'Is .md any different from .txt?',
      a: "A little. A .txt is read line by line, in the shapes above. A .md is read as Markdown first, so its nested bullets and its headings with text under them can become cards too. In a .md, a single colon, a full-width colon and an en or em dash do not split a line: use ' - ' or '::' there.",
    },
  ],
};

const onenoteToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Convert a Word document to Anki',
      href: '/convert/word-to-anki/',
    },
    { label: 'Convert a PDF to Anki', href: '/pdf-to-anki/' },
    {
      label: 'Handwritten notes to Anki: a guide',
      href: '/answers/handwritten-notes-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/onenote-to-anki',
  title: 'OneNote to Anki: notebook into cards | 2anki',
  description:
    'Export a OneNote page to Word or PDF, upload it, and get an Anki deck. In typed notes, headings become card fronts and the text under them the back.',
  h1: 'OneNote to Anki: turn a notebook page into flashcards',
  subhead:
    'Export a OneNote page to Word or PDF, upload it, and download a .apkg deck. In typed notes, each heading becomes a card front and the text under it the back.',
  whatComesAcross: onenoteFidelityProof,
  faqs: [
    {
      q: 'Can I export directly from OneNote to Anki?',
      a: "Not directly. OneNote has no Anki export. Export the page to PDF or Word first, then upload that file to 2anki to get an Anki deck. It's one extra step and takes a few seconds in OneNote's File menu.",
    },
    {
      q: 'Should I export as PDF or Word?',
      a: "Either works. Word (.docx) tends to preserve headings and lists more reliably, which gives cleaner card splits. PDF is fine when Word export isn't available. Try Word first if your page has clear headings.",
    },
    {
      q: 'How do my OneNote headings become cards?',
      a: "In typed notes, each heading becomes the front of a card and the text beneath it becomes the back. In a PDF, a short line followed by longer text counts as a heading. Pages you've structured with headings and short sections convert into the most useful decks; unstructured pages give the converter less to work with.",
    },
    {
      q: 'Will my handwritten OneNote notes convert?',
      a: "Not into text cards. Ink and handwriting export as images, not text, so 2anki can't read the words. A PDF of handwritten pages can still become image cards: 2anki asks whether to make two pages per card or one card per page. Typed text gives you text cards you can edit.",
    },
    {
      q: 'What file do I get back?',
      a: 'An .apkg file. Import it into Anki on desktop or mobile, then sync to AnkiWeb if you use it. No manual card entry. The deck is ready to study.',
    },
  ],
};

const evernoteToAnki: LandingCopy = {
  relatedLinks: [
    { label: 'Convert an HTML file to Anki', href: '/convert/html-to-anki/' },
    { label: 'Convert Notion pages to Anki', href: '/notion-to-anki/' },
    {
      label: 'Convert a Word document to Anki',
      href: '/convert/word-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/evernote-to-anki',
  title: 'Evernote to Anki: notes into flashcards | 2anki',
  description:
    'Export Evernote notes to HTML, upload the file, and download an Anki deck. Your headings and lists become cards that open clean in Anki.',
  h1: 'Evernote to Anki: turn exported notes into flashcards',
  subhead:
    'Export your Evernote notes to HTML, upload the file, and download a .apkg deck. Nested lists and headings with text under them become cards.',
  whatComesAcross: notesAppFidelityProof,
  faqs: [
    {
      q: 'How do I export Evernote notes to Anki?',
      a: 'Export the note from the Evernote desktop app as HTML (select the note, right-click, Export, choose HTML). Upload the .html file to 2anki and download an .apkg deck you import into Anki.',
    },
    {
      q: "Does 2anki read Evernote's .enex export?",
      a: "Not directly. The .enex format isn't supported. Export your notes as HTML instead. If your Evernote version only offers ENEX, open the note in the web view and save it as HTML from your browser, then upload that file.",
    },
    {
      q: 'Will images from my Evernote notes come across?',
      a: 'Yes, when you upload them with the HTML. Exporting a note with images gives you an .html file plus a folder of images. Zip them together and upload the zip, and the images embed in the cards.',
    },
    {
      q: 'Why did my note become one card instead of many?',
      a: "Cards come from structure. A note that's one long block of prose has no front/back split to work from. Use nested lists, where each item's sub-list becomes the back, or headings with text under them, or write Q: and A: lines. On a paid plan, AI mode can also write question-and-answer cards from the text.",
    },
    {
      q: 'Do I need an Anki add-on to import the deck?',
      a: 'No. 2anki gives you a standard .apkg file. Open it with File → Import in Anki, or double-click it, and the cards load into a new deck. It works on desktop Anki and syncs to AnkiWeb.',
    },
  ],
};

const googleDocsToAnki: LandingCopy = {
  relatedLinks: [
    {
      label: 'Google Docs to Anki: a step-by-step guide',
      href: '/answers/google-docs-to-anki/',
    },
    {
      label: 'Convert a Word document to Anki',
      href: '/convert/word-to-anki/',
    },
    {
      label: 'Convert Markdown and Obsidian notes to Anki',
      href: '/markdown-to-anki/',
    },
    { label: 'Browse every converter', href: '/convert/' },
  ],
  pathname: '/convert/google-docs-to-anki',
  title: 'Google Docs to Anki: docs to a deck | 2anki',
  description:
    'Turn a Google Doc into an Anki deck. Download as Word or Markdown, upload, and get a .apkg. Headings become card fronts, images embed, and tables become cards.',
  h1: 'Google Docs to Anki: convert docs to flashcards',
  subhead:
    'Download your doc as Word or Markdown, upload it, and download a .apkg deck. Headings become card fronts, images embed, tables become cards.',
  whatComesAcross: ankiFidelityProof,
  faqs: [
    {
      q: 'Can I connect Google Docs to 2anki directly?',
      a: 'No. Download the doc as Word (.docx) or Markdown first (File → Download in Google Docs), then upload the file. It converts the same way as any Word or Markdown upload.',
    },
    {
      q: 'Do images from my Google Doc come across?',
      a: 'Yes, when you export as Word (.docx). Images embed directly in the cards.',
    },
    {
      q: 'Will a two-column table become flashcards?',
      a: 'Yes. A term-and-definition table converts one card per row, with the term on the front and the definition on the back. Export as Word to keep the table structure intact.',
    },
    {
      q: 'Do I need to install an add-on in Anki?',
      a: 'No. 2anki produces a standard .apkg file. Double-click it in Anki and the deck imports. No add-on is required.',
    },
    {
      q: 'Is Google Docs to Anki free?',
      a: 'The free plan covers your first 100 cards a month. Larger decks and unlimited monthly cards are on the paid plan.',
    },
  ],
};

export const CONVERT_LANDING_PAGES: ReadonlyMap<string, LandingCopy> = new Map([
  ['notion-to-anki', notionToAnki],
  ['pdf-to-anki', pdfToAnki],
  ['markdown-to-anki', markdownToAnki],
  ['csv-to-anki', csvToAnki],
  ['html-to-anki', htmlToAnki],
  ['apkg-to-csv', apkgToCsv],
  ['notion-tables-to-anki', notionTablesToAnki],
  ['notion-toggles-to-anki', notionTogglesToAnki],
  ['notion-export-to-anki', notionExportToAnki],
  ['brainscape-to-anki', brainscapeToAnki],
  ['lingvist-to-anki', lingvistToAnki],
  ['studystack-to-anki', studystackToAnki],
  ['pleco-to-anki', plecoToAnki],
  ['zorbi-to-anki', zorbiToAnki],
  ['language-reactor-to-anki', languageReactorToAnki],
  ['epub-to-anki', epubToAnki],
  ['kindle-to-anki', kindleToAnki],
  ['excel-to-anki', excelToAnki],
  ['word-to-anki', wordToAnki],
  ['obsidian-to-anki', obsidianToAnki],
  ['photo-to-anki', photoToAnki],
  ['google-slides-to-anki', googleSlidesToAnki],
  ['screenshot-to-anki', screenshotToAnki],
  ['google-sheets-to-anki', googleSheetsToAnki],
  ['txt-to-anki', txtToAnki],
  ['onenote-to-anki', onenoteToAnki],
  ['evernote-to-anki', evernoteToAnki],
  ['google-docs-to-anki', googleDocsToAnki],
]);

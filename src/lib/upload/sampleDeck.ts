export const SAMPLE_DECK_NAME = 'Sample deck — Biology 101';

export const SAMPLE_DECK_FILENAME = 'Sample deck — Biology 101.html';

export const SAMPLE_DECK_CARD_OPTIONS: Readonly<Record<string, string>> = {
  'mcq-enabled': 'true',
  'enable-input': 'true',
  'overlapping-cloze': 'show-all',
};

const ANIMAL_CELL_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160">' +
  '<ellipse cx="120" cy="80" rx="110" ry="70" fill="#fde7c8" stroke="#c2410c" stroke-width="4"/>' +
  '<ellipse cx="55" cy="60" rx="16" ry="8" fill="#f97316"/>' +
  '<ellipse cx="180" cy="105" rx="16" ry="8" fill="#f97316"/>' +
  '<circle cx="120" cy="80" r="28" fill="#7c3aed"/>' +
  '<circle cx="128" cy="74" r="8" fill="#4c1d95"/>' +
  '</svg>';

const ANIMAL_CELL_IMAGE = `<img src="data:image/svg+xml;base64,${Buffer.from(ANIMAL_CELL_SVG).toString('base64')}" alt="Diagram of an animal cell">`;

interface SampleToggle {
  question: string;
  answer: string;
  cards: number;
}

const MITOSIS_PHASES = ['Prophase', 'Metaphase', 'Anaphase', 'Telophase'];

const TOGGLES: ReadonlyArray<SampleToggle> = [
  {
    question: 'Which organelle produces most of the cell’s ATP?',
    answer: '<p>The mitochondrion.</p>',
    cards: 1,
  },
  {
    question:
      'What are the building blocks of proteins? <del>biochemistry</del>',
    answer: '<p>Amino acids.</p>',
    cards: 1,
  },
  {
    question: '🔄 Photosynthesis',
    answer:
      '<p>How plants turn light, water and carbon dioxide into sugar and oxygen.</p>',
    cards: 2,
  },
  {
    question: '<code>Ribosomes</code> build proteins from amino acids.',
    answer: '',
    cards: 1,
  },
  {
    question:
      'In DNA, adenine pairs with <code>thymine</code> and guanine pairs with <code>cytosine</code>.',
    answer: '',
    cards: 1,
  },
  {
    question: 'The basic unit of life is the <strong>cell</strong>',
    answer: '<p>Every living thing is made of one or more cells.</p>',
    cards: 1,
  },
  {
    question: 'Where in a plant cell does photosynthesis happen?',
    answer:
      '<ul class="to-do-list">' +
      '<li><div class="checkbox checkbox-off"></div> Mitochondrion</li>' +
      '<li><div class="checkbox checkbox-on"></div> Chloroplast</li>' +
      '<li><div class="checkbox checkbox-off"></div> Nucleus</li>' +
      '<li><div class="checkbox checkbox-off"></div> Ribosome</li>' +
      '</ul>' +
      '<p>Chloroplasts hold chlorophyll, the pigment that captures light.</p>',
    cards: 1,
  },
  {
    question: 'The phases of mitosis, in order',
    answer: `<ol class="numbered-list">${MITOSIS_PHASES.map((phase) => `<li>${phase}</li>`).join('')}</ol>`,
    cards: MITOSIS_PHASES.length,
  },
  {
    question: `${ANIMAL_CELL_IMAGE} Which organelle is shaded purple?`,
    answer: '<p>The nucleus.</p>',
    cards: 1,
  },
];

export const SAMPLE_DECK_CARD_COUNT = TOGGLES.reduce(
  (sum, toggle) => sum + toggle.cards,
  0
);

function toggle({ question, answer }: SampleToggle): string {
  return `<details class="toggle" open=""><summary>${question}</summary><div class="indented">${answer}</div></details>`;
}

export const SAMPLE_DECK_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${SAMPLE_DECK_NAME}</title></head><body><article class="page sans"><header><h1 class="page-title">${SAMPLE_DECK_NAME}</h1></header><div class="page-body">${TOGGLES.map(toggle).join('')}</div></article></body></html>`;

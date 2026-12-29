import type { WhatComesAcrossItem } from '../LandingPage/types';

const oneRowOneCard: WhatComesAcrossItem = {
  title: 'One row, one card',
  body: 'Column A becomes the front and column B the back. Other columns are left off the card.',
};

const headerRowSkipped: WhatComesAcrossItem = {
  title: 'Header rows are skipped',
  body: 'A first row that names its columns front and back, or question and answer, does not become a card.',
};

const tagsInAnki: WhatComesAcrossItem = {
  title: 'Add tags in Anki',
  body: 'A tag column in the file is not read. Tag the cards in Anki after import.',
};

export const spreadsheetFidelityProof: WhatComesAcrossItem[] = [
  oneRowOneCard,
  headerRowSkipped,
  {
    title: 'Cell text, no media',
    body: 'Cards hold the text of each cell. Add images or audio in Anki after import.',
  },
  tagsInAnki,
];

export const languageReactorFidelityProof: WhatComesAcrossItem[] = [
  oneRowOneCard,
  headerRowSkipped,
  {
    title: 'Images and audio stay out',
    body: 'The image and audio files in the ZIP are not added to the deck. Cards hold text only.',
  },
  tagsInAnki,
];

export const plecoFidelityProof: WhatComesAcrossItem[] = [
  {
    title: 'One line, one card',
    body: 'The first column becomes the front. The other columns go on the back.',
  },
  {
    title: 'Text only',
    body: 'Cards hold the text of the export. Add audio or images in Anki after import.',
  },
  {
    title: 'Add tags in Anki',
    body: 'Pleco categories are not read as tags. Tag the cards in Anki after import.',
  },
];

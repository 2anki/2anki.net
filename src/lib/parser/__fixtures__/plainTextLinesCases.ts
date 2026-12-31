const lines = (...rows: string[]) => rows.join('\n');

const NINE_TERMS = [
  'Gax',
  'Nob',
  'Zorb',
  'Mito',
  'Ion',
  'Atom',
  'Cell',
  'Gene',
  'Lipid',
];

export const PLAIN_TEXT_LINES_CASES: Record<string, string> = {
  'spaced hyphen rows with colon lines': lines(
    'Gax - a light gas',
    'Nob - a door knob',
    'Zorb: round',
    'Flim: flat'
  ),
  'equals rows with colon lines': lines(
    'Gax = a light gas',
    'Nob = a door knob',
    'Zorb: round',
    'Flim: flat'
  ),
  'tab rows with colon lines': lines(
    'Gax\ta light gas',
    'Nob\ta door knob',
    'Zorb\tround',
    'Flim: flat'
  ),
  'bullet rows with colon lines': lines(
    '- Gax: a light gas',
    '- Nob: a door knob',
    '* Zorb: round',
    '+ Flim - flat'
  ),
  'one-comma rows with a colon line': lines(
    ...NINE_TERMS.map((term) => `${term}, the ${term} meaning`),
    'Flim: flat'
  ),
  'semicolon rows with a colon row': [
    ...NINE_TERMS.map((term) => `${term},the ${term} meaning`),
    'Flim: flat',
  ].join('; '),
  'Q: and A: pairs with colon lines': lines(
    'Q: Zorb shape?',
    'A: Round',
    '',
    'Gax: a light gas',
    'Nob: a knob'
  ),
  'a mixed file with a heading, dashes, tabs and colon lines': lines(
    '# Week three',
    'Gax - a light gas',
    'Nob\ta door knob',
    'Zorb = round',
    'Flim: flat',
    'Mito :: power',
    'Ion – charged'
  ),
  'mostly prose with a few colon lines': lines(
    'The cell membrane controls what enters the cell.',
    'Mitochondria produce ATP through respiration.',
    'Note: read chapter two first.',
    'Ribosomes build proteins from amino acids.',
    'Osmosis: water moving',
    'Diffusion spreads particles out over time.'
  ),
};

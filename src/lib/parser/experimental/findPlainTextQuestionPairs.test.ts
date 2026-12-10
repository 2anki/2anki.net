import { findPlainTextQuestionPairs } from './findPlainTextQuestionPairs';

const lines = (...rows: string[]) => rows.join('\n');

describe('findPlainTextQuestionPairs', () => {
  it('pairs Q: and A: lines', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: What is the capital of France?',
          'A: Paris',
          '',
          'q: Who wrote Hamlet?',
          'a: Shakespeare'
        )
      )
    ).toEqual([
      { question: 'What is the capital of France?', answer: ['Paris'] },
      { question: 'Who wrote Hamlet?', answer: ['Shakespeare'] },
    ]);
  });

  it('keeps the lines after A: until a blank line', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Name two noble gases?',
          'A:',
          'Helium',
          'Neon',
          '',
          'Unrelated closing note'
        )
      )
    ).toEqual([
      { question: 'Name two noble gases?', answer: ['Helium', 'Neon'] },
    ]);
  });

  it('accepts a single Q: and A: pair', () => {
    expect(findPlainTextQuestionPairs(lines('Q: 2 + 2?', 'A: 4'))).toHaveLength(
      1
    );
  });

  it('drops a Q: line with no answer', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: What is osmosis?',
          'Q: What is diffusion?',
          'A: Spreading out'
        )
      )
    ).toEqual([{ question: 'What is diffusion?', answer: ['Spreading out'] }]);
  });

  it('pairs numbered questions with the answer on the next line', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          '1. What is osmosis?',
          'Water crossing a membrane.',
          '2) What is diffusion?',
          '',
          'Particles spreading out.'
        )
      )
    ).toEqual([
      { question: 'What is osmosis?', answer: ['Water crossing a membrane.'] },
      { question: 'What is diffusion?', answer: ['Particles spreading out.'] },
    ]);
  });

  it('pairs bulleted questions with the answer on the following lines', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          '- Which valve guards the left ventricle?',
          'The mitral valve',
          '* What drains the lungs?',
          'The pulmonary veins'
        )
      )
    ).toEqual([
      {
        question: 'Which valve guards the left ventricle?',
        answer: ['The mitral valve'],
      },
      { question: 'What drains the lungs?', answer: ['The pulmonary veins'] },
    ]);
  });

  it('needs at least two listed questions with answers', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('- Any questions?', 'The meeting ended at five.')
      )
    ).toEqual([]);
  });

  it('ignores a listed question with no answer before the next question', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          '1. What is X?',
          '2. What is Y?',
          'Y is a letter.',
          '3. What is Z?',
          'Z is last.'
        )
      )
    ).toEqual([
      { question: 'What is Y?', answer: ['Y is a letter.'] },
      { question: 'What is Z?', answer: ['Z is last.'] },
    ]);
  });

  it('reads a file that starts with a byte order mark and uses Windows line endings', () => {
    expect(
      findPlainTextQuestionPairs('﻿Q: Capital of Spain?\r\nA: Madrid\r\n')
    ).toEqual([{ question: 'Capital of Spain?', answer: ['Madrid'] }]);
  });

  it.each([
    [
      'a recipe',
      lines(
        'Pancakes',
        '',
        'Ingredients',
        '1. 2 eggs',
        '2. 1 cup flour',
        '3. 1 cup milk',
        '',
        'Method',
        'Whisk everything and fry.'
      ),
    ],
    [
      'a table of contents',
      lines(
        'Contents',
        '1. Introduction',
        '2. Cell structure',
        '3. Metabolism',
        'Appendix',
        'Index'
      ),
    ],
    [
      'a log file',
      lines(
        '2026-12-01 10:00:01 INFO server started',
        '2026-12-01 10:00:02 WARN slow query',
        '- retrying',
        '2026-12-01 10:00:03 ERROR timeout'
      ),
    ],
    [
      'YAML',
      lines(
        'name: build',
        'on: push',
        'jobs:',
        '  test:',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '      - run: npm ci'
      ),
    ],
    [
      'a code listing',
      lines(
        'def total(xs):',
        '    # add them up',
        '    return sum(xs)',
        '',
        '## also a comment',
        'x = [',
        '- 1,',
        ']'
      ),
    ],
    [
      'a numbered shopping list',
      lines('1. bread', '2. milk', '3. eggs', 'Remember the coupons'),
    ],
  ])('finds no pairs in %s', (_label, text) => {
    expect(findPlainTextQuestionPairs(text)).toEqual([]);
  });
});

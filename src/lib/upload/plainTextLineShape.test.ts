import { plainTextLineShape } from './plainTextLineShape';

describe('plainTextLineShape', () => {
  it.each([
    ['colon', 'Mitochondria: powerhouse of the cell\nRibosome: makes proteins'],
    [
      'dash',
      'Mitochondria – powerhouse of the cell\nRibosome — makes proteins',
    ],
    ['dash', 'Mitochondria -powerhouse of the cell\nRibosome- makes proteins'],
    ['numbered', '1. What is osmosis?\n2) What is diffusion?'],
    ['bullet', '- Mitochondria\n* Ribosome\n• Nucleus'],
    ['qa_label', 'Question 1: What is osmosis?\nAnswer: water moving'],
    ['question', 'What is osmosis?\nWhat is diffusion?'],
    ['heading', '# Cells\n## Organelles'],
    [
      'accepted',
      'Mitochondria - powerhouse\nRibosome = protein maker\nNucleus\tcontrol',
    ],
    ['arrow_or_pipe', 'Mitochondria -> powerhouse\nRibosome | protein maker'],
    [
      'prose',
      'Osmosis moves water across a membrane toward the side with more solute.',
    ],
  ])('reads %s lines', (shape, text) => {
    expect(plainTextLineShape(text).text_line_shape).toBe(shape);
  });

  it('names the shape most lines share', () => {
    const text = [
      '# Biology',
      'Mitochondria: powerhouse of the cell',
      'Ribosome: makes proteins',
      'Some loose sentence about cells.',
      'Nucleus: holds the DNA',
    ].join('\n');

    expect(plainTextLineShape(text)).toEqual({
      text_line_shape: 'colon',
      text_line_count_bucket: '2-9',
    });
  });

  it('breaks a tie toward the shape listed first', () => {
    expect(
      plainTextLineShape('Ribosome: makes proteins\n1. What is osmosis?')
        .text_line_shape
    ).toBe('numbered');
  });

  it('ignores blank lines, a byte order mark and Windows line ends', () => {
    expect(
      plainTextLineShape('﻿Ribosome: makes proteins\r\n\r\n   \r\n')
    ).toEqual({ text_line_shape: 'colon', text_line_count_bucket: '1' });
  });

  it.each([
    ['a', 'a' + ' '.repeat(200_000) + 'x'],
    ['q', 'Question' + ' 1'.repeat(100_000) + 'x'],
    ['dash', 'x' + ' '.repeat(200_000) + 'y'],
  ])(
    'reads a long whitespace line after %s in linear time',
    (_label, line) => {
      expect(plainTextLineShape(line).text_line_shape).toBe('prose');
    },
    1_000
  );

  it('names the shape from the first 2000 lines and counts them all', () => {
    const text = [
      ...Array.from({ length: 2000 }, (_, i) => `Term ${i}: meaning`),
      ...Array.from({ length: 3000 }, (_, i) => `${i + 1}. A question`),
    ].join('\n');

    expect(plainTextLineShape(text)).toEqual({
      text_line_shape: 'colon',
      text_line_count_bucket: '200+',
    });
  });

  it('reads a file with no text as empty', () => {
    expect(plainTextLineShape(' \n\n\t\n')).toEqual({
      text_line_shape: 'empty',
      text_line_count_bucket: '0',
    });
  });

  it.each([
    [1, '1'],
    [9, '2-9'],
    [10, '10-49'],
    [49, '10-49'],
    [50, '50-199'],
    [199, '50-199'],
    [200, '200+'],
  ])('buckets %i lines as %s', (count, bucket) => {
    const text = Array.from(
      { length: count },
      (_, i) => `Term ${i}: meaning`
    ).join('\n');
    expect(plainTextLineShape(text).text_line_count_bucket).toBe(bucket);
  });
});

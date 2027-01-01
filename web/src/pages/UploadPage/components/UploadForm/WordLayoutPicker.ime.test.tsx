import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import WordLayoutPicker from './WordLayoutPicker';
import type { WordLayoutPrompt } from '../../../../lib/upload/wordLayout';

vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));

const twoLayouts: WordLayoutPrompt = {
  cardCount: 12,
  blankCount: 12,
  layouts: [
    {
      layout: 'next-line',
      cards: 6,
      filled: 6,
      sample: { front: 'Term: Mitosis', back: 'Meaning: cell division' },
    },
    {
      layout: 'labels',
      cards: 6,
      filled: 6,
      sample: { front: 'Mitosis', back: 'cell division' },
    },
  ],
  best: 'labels',
  savedLayout: null,
};

function renderPickerWithLabelsFocused() {
  const onMake = vi.fn();
  render(
    <WordLayoutPicker
      icon={null}
      filename="biology notes.docx"
      prompt={twoLayouts}
      plan="paying"
      claudeOffered
      aiProviderName="Anthropic"
      canRemember
      busy={false}
      onMake={onMake}
      onKeepAsIs={vi.fn()}
      onDifferentFile={vi.fn()}
    />
  );
  const labels = screen.getByRole('radio', {
    name: 'Labels such as Question: and Answer:',
  });
  expect(labels).toBeChecked();
  labels.focus();
  return { labels, onMake };
}

describe('WordLayoutPicker Enter during IME composition', () => {
  it('does not make the deck on an Enter Safari reports as keyCode 229', () => {
    const { labels, onMake } = renderPickerWithLabelsFocused();

    fireEvent.keyDown(labels, { key: 'Enter', code: 'Enter', keyCode: 229 });

    expect(onMake).not.toHaveBeenCalled();
  });

  it('makes the deck on a plain Enter', () => {
    const { labels, onMake } = renderPickerWithLabelsFocused();

    fireEvent.keyDown(labels, { key: 'Enter', code: 'Enter', keyCode: 13 });

    expect(onMake).toHaveBeenCalledWith('labels', false);
  });
});

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import WordLayoutPicker from './WordLayoutPicker';
import type { WordLayoutPrompt } from '../../../../lib/upload/wordLayout';

vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));

import { track } from '../../../../lib/analytics/track';

const trackMock = vi.mocked(track);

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

// Only "each question, then its answer below it" fits: nothing is
// preselected, so the person has not chosen yet.
const nothingPreselected: WordLayoutPrompt = {
  ...twoLayouts,
  layouts: [twoLayouts.layouts[0]],
  best: null,
};

function renderPicker(
  overrides: Partial<React.ComponentProps<typeof WordLayoutPicker>> = {}
) {
  const props: React.ComponentProps<typeof WordLayoutPicker> = {
    icon: null,
    filename: 'biology notes.docx',
    prompt: twoLayouts,
    plan: 'paying',
    claudeOffered: true,
    aiProviderName: 'Anthropic',
    canRemember: true,
    busy: false,
    onMake: vi.fn(),
    onKeepAsIs: vi.fn(),
    onDifferentFile: vi.fn(),
    ...overrides,
  };
  render(<WordLayoutPicker {...props} />);
  return props;
}

const NEXT_LINE = 'Each question, then its answer below it';
const LABELS = 'Labels such as Question: and Answer:';
const CLAUDE = 'Let AI write the cards';
const REMEMBER = 'Remember this for my Word files';

const radio = (name: string) => screen.getByRole('radio', { name });

/** keydown on the focused element; false means the page cancelled it. */
function enter(element: HTMLElement, init: { repeat?: boolean } = {}) {
  element.focus();
  expect(element).toHaveFocus();
  return fireEvent.keyDown(element, { key: 'Enter', code: 'Enter', ...init });
}

describe('WordLayoutPicker: Enter', () => {
  beforeEach(() => trackMock.mockClear());

  it('makes the deck with the selected ordinary layout, once', () => {
    const props = renderPicker();
    expect(radio(LABELS)).toBeChecked();
    expect(enter(radio(LABELS))).toBe(false);
    expect(props.onMake).toHaveBeenCalledTimes(1);
    expect(props.onMake).toHaveBeenCalledWith('labels', false);
  });

  it('makes the deck with an ordinary layout when no Claude option exists', () => {
    const props = renderPicker({
      claudeOffered: false,
      canRemember: false,
      plan: 'anon',
    });
    fireEvent.click(radio(NEXT_LINE));
    expect(enter(radio(NEXT_LINE))).toBe(false);
    expect(props.onMake).toHaveBeenCalledTimes(1);
    expect(props.onMake).toHaveBeenCalledWith('next-line', false);
  });

  it('passes the remembered flag only when the box was ticked by hand', () => {
    const props = renderPicker();
    fireEvent.click(screen.getByRole('checkbox', { name: REMEMBER }));
    enter(radio(LABELS));
    expect(props.onMake).toHaveBeenCalledWith('labels', true);
  });

  it('does nothing on the Remember checkbox except stop the form submitting', () => {
    const props = renderPicker();
    const box = screen.getByRole('checkbox', { name: REMEMBER });
    expect(enter(box)).toBe(false);
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(enter(box)).toBe(false);
    expect(box).toBeChecked();
    expect(props.onMake).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'word_layout_chosen',
      expect.anything()
    );
  });

  it('does nothing on the selected Claude radio except stop the form submitting', () => {
    const props = renderPicker();
    fireEvent.click(radio(CLAUDE));
    expect(radio(CLAUDE)).toBeChecked();
    expect(enter(radio(CLAUDE))).toBe(false);
    expect(props.onMake).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'word_layout_chosen',
      expect.anything()
    );
  });

  it('does nothing on an ordinary radio while Claude is the chosen option', () => {
    const props = renderPicker();
    fireEvent.click(radio(CLAUDE));
    // Focus and selection can part (a click that does not move focus, as in
    // Safari): focus rests on an ordinary radio, Claude is chosen.
    expect(enter(radio(LABELS))).toBe(false);
    expect(radio(CLAUDE)).toBeChecked();
    expect(props.onMake).not.toHaveBeenCalled();
  });

  it('does nothing on a focused ordinary radio that is not the chosen one', () => {
    const props = renderPicker();
    expect(radio(LABELS)).toBeChecked();
    expect(enter(radio(NEXT_LINE))).toBe(false);
    expect(props.onMake).not.toHaveBeenCalled();
  });

  it('does nothing when nothing is chosen yet', () => {
    const props = renderPicker({ prompt: nothingPreselected });
    expect(radio(NEXT_LINE)).not.toBeChecked();
    expect(enter(radio(NEXT_LINE))).toBe(false);
    expect(props.onMake).not.toHaveBeenCalled();
  });

  it('adds no second deck when Enter is held down', () => {
    const props = renderPicker();
    const target = radio(LABELS);
    expect(enter(target, { repeat: true })).toBe(false);
    expect(props.onMake).not.toHaveBeenCalled();
    enter(target);
    enter(target, { repeat: true });
    enter(target, { repeat: true });
    expect(props.onMake).toHaveBeenCalledTimes(1);
  });

  it('ignores the Enter that confirms an IME composition', () => {
    const props = renderPicker();
    const target = radio(LABELS);
    target.focus();
    expect(fireEvent.keyDown(target, { key: 'Enter', isComposing: true })).toBe(
      false
    );
    expect(props.onMake).not.toHaveBeenCalled();
  });

  it('adds nothing while a deck is already being made', () => {
    const props = renderPicker({ busy: true });
    expect(enter(radio(LABELS))).toBe(false);
    expect(props.onMake).not.toHaveBeenCalled();
  });

  it('leaves Space and the arrow keys to the radio group', () => {
    const props = renderPicker();
    const labels = radio(LABELS);
    labels.focus();
    for (const key of [
      ' ',
      'ArrowDown',
      'ArrowUp',
      'ArrowLeft',
      'ArrowRight',
    ]) {
      expect(fireEvent.keyDown(labels, { key })).toBe(true);
      expect(fireEvent.keyUp(labels, { key })).toBe(true);
    }
    expect(trackMock).not.toHaveBeenCalledWith(
      'word_layout_chosen',
      expect.anything()
    );
    // The browser answers an arrow by checking the next radio.
    fireEvent.click(radio(NEXT_LINE));
    expect(radio(NEXT_LINE)).toBeChecked();
    fireEvent.click(radio(CLAUDE));
    expect(radio(CLAUDE)).toBeChecked();
    expect(props.onMake).not.toHaveBeenCalled();
  });

  it('keeps the Make my deck button working by click and by its own Enter', () => {
    const props = renderPicker();
    fireEvent.click(radio(NEXT_LINE));
    const button = screen.getByRole('button', { name: 'Make my deck' });
    button.focus();
    // A button's own Enter is not cancelled by the group; the browser then
    // turns it into one click.
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
    fireEvent.click(button);
    expect(props.onMake).toHaveBeenCalledTimes(1);
    expect(props.onMake).toHaveBeenCalledWith('next-line', false);
  });

  it('makes the deck with the Claude choice only by the explicit button', () => {
    const props = renderPicker();
    fireEvent.click(radio(CLAUDE));
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    expect(props.onMake).toHaveBeenCalledTimes(1);
    expect(props.onMake).toHaveBeenCalledWith('claude', false);
  });
});

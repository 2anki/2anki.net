import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../lib/i18n';
import { HomeDemo } from './HomeDemo';

const CARDS = [
  {
    front: 'Which nerve supplies the deltoid?',
    back: 'Axillary nerve',
    detail:
      'Roots C5 and C6. At risk in a fracture of the surgical neck of the humerus.',
  },
  {
    front: 'Which nerve is at risk in a midshaft humerus fracture?',
    back: 'Radial nerve',
  },
  {
    front: 'What does the musculocutaneous nerve supply?',
    back: 'The flexor muscles of the upper arm',
  },
] as const;

function renderDemo() {
  return render(
    <MemoryRouter>
      <HomeDemo />
    </MemoryRouter>
  );
}

function source() {
  return screen.getByRole('group', { name: 'Notion page' });
}

function preview() {
  return screen.getByRole('figure', { name: 'The card in Anki' });
}

function toggle(index: number) {
  return within(source()).getByRole('button', {
    name: CARDS[index].front,
  });
}

function controlledElement(button: HTMLElement) {
  const id = button.getAttribute('aria-controls');
  if (id == null) throw new Error('missing aria-controls');
  const element = document.getElementById(id);
  if (element == null) throw new Error(`missing controlled element ${id}`);
  return element;
}

function showAnswer() {
  return within(preview()).getByRole('button', { name: 'Show answer' });
}

function expectSelection(index: number) {
  const buttons = within(source()).getAllByRole('button');
  expect(buttons).toHaveLength(3);
  expect(
    buttons.filter((button) => button.getAttribute('aria-current') === 'true')
  ).toHaveLength(1);

  for (const [position, card] of CARDS.entries()) {
    const button = toggle(position);
    const body = controlledElement(button);
    if (position === index) {
      expect(button).toHaveAttribute('aria-current', 'true');
    } else {
      expect(button).not.toHaveAttribute('aria-current');
    }
    expect(body).toHaveTextContent(card.back);
    if (position === index) {
      expect(body).toBeVisible();
    } else {
      expect(body).not.toBeVisible();
    }
  }

  expect(within(preview()).getByText(CARDS[index].front)).toBeVisible();
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent(`Card ${index + 1} of 3`);
  expect(within(status).getByText(`${index + 1} / 3`)).toHaveAttribute(
    'aria-hidden',
    'true'
  );
}

describe('HomeDemo', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('shows the verified Notion page, deck, file and counts', () => {
    renderDemo();

    expect(
      screen.getByRole('region', { name: 'How your notes become cards' })
    ).toBeInTheDocument();
    expect(
      within(source()).getByRole('heading', { name: 'Upper limb: nerves' })
    ).toBeVisible();
    expect(within(preview()).getByText('Upper limb: nerves')).toBeVisible();
    expect(within(preview()).getByText('Basic')).toBeVisible();
    expect(screen.getByText('Upper limb: nerves.apkg')).toBeVisible();
    expect(screen.getByText('3 cards')).toBeVisible();
    expect(screen.getByText('3 toggles')).toBeVisible();
    expect(screen.getByText('Select a toggle to see its card.')).toBeVisible();
    expect(screen.queryByRole('tablist')).toBeNull();
    expectSelection(0);
  });

  it('pairs every toggle with a distinct body and keeps one open', () => {
    renderDemo();
    const buttons = within(source()).getAllByRole('button');
    const bodies = buttons.map(controlledElement);

    expect(new Set(bodies).size).toBe(3);
    for (const button of buttons) {
      expect(button).toHaveAttribute('type', 'button');
      expect(source()).toContainElement(controlledElement(button));
    }

    for (const index of [1, 1, 2, 0, 0]) {
      fireEvent.click(toggle(index));
      expectSelection(index);
      expect(showAnswer()).not.toHaveAttribute('aria-expanded');
      expect(controlledElement(showAnswer())).not.toBeVisible();
    }
  });

  it('reveals and hides each verified answer and its detail', () => {
    renderDemo();

    for (const [index, card] of CARDS.entries()) {
      fireEvent.click(toggle(index));
      const button = showAnswer();
      const answer = controlledElement(button);

      expect(button).not.toHaveAttribute('aria-expanded');
      expect(answer).not.toBeVisible();
      expect(within(preview()).getByText('Front')).toBeInTheDocument();
      expect(within(preview()).getByText(card.front)).toBeVisible();

      fireEvent.click(button);

      const hide = within(preview()).getByRole('button', {
        name: 'Hide answer',
      });
      expect(hide).not.toHaveAttribute('aria-expanded');
      expect(controlledElement(hide)).toBe(answer);
      expect(answer).toBeVisible();
      expect(within(answer).getByText('Back')).toBeInTheDocument();
      expect(within(answer).getByText(card.back)).toBeVisible();
      expect(
        within(controlledElement(toggle(index))).getByText(card.back)
      ).toBeVisible();

      if ('detail' in card) {
        expect(within(answer).getByText(card.detail)).toBeVisible();
        expect(
          within(controlledElement(toggle(index))).getByText(card.detail)
        ).toBeVisible();
      } else {
        expect(answer.querySelector('p')).toBeNull();
      }

      fireEvent.click(hide);
      expect(showAnswer()).not.toHaveAttribute('aria-expanded');
      expect(answer).not.toBeVisible();
    }
  });

  it('clears the answer when a different toggle or pager button is used', () => {
    renderDemo();

    fireEvent.click(showAnswer());
    fireEvent.click(toggle(1));
    expectSelection(1);
    expect(controlledElement(showAnswer())).not.toBeVisible();

    fireEvent.click(showAnswer());
    fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
    expectSelection(2);
    expect(controlledElement(showAnswer())).not.toBeVisible();

    fireEvent.click(showAnswer());
    fireEvent.click(screen.getByRole('button', { name: 'Previous card' }));
    expectSelection(1);
    expect(controlledElement(showAnswer())).not.toBeVisible();
  });

  it('wraps both directions and synchronizes the status and open toggle', () => {
    renderDemo();

    const next = screen.getByRole('button', { name: 'Next card' });
    const previous = screen.getByRole('button', { name: 'Previous card' });

    expectSelection(0);

    for (const index of [1, 2, 0]) {
      fireEvent.click(next);
      expectSelection(index);
    }

    for (const index of [2, 1, 0]) {
      fireEvent.click(previous);
      expectSelection(index);
    }
  });

  it('keeps both connector drawings decorative', () => {
    renderDemo();

    for (const direction of ['horizontal', 'vertical']) {
      const connector = screen.getByTestId(`home-connector-${direction}`);
      expect(connector.tagName.toLowerCase()).toBe('svg');
      expect(connector).toHaveAttribute('aria-hidden', 'true');
      expect(connector).toHaveAttribute('focusable', 'false');
    }
  });

  it('has no inert review controls or external media', () => {
    const { container } = renderDemo();

    expect(container.querySelector('img, iframe, video, audio')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /^(Again|Hard|Good|Easy)$/ })
    ).toBeNull();
  });
});

import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../lib/i18n';
import { HomeDemo } from './HomeDemo';

const EXAMPLES = [
  {
    format: 'Notion',
    deck: 'Upper limb: nerves',
    cards: [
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
    ],
  },
  {
    format: 'PDF',
    deck: 'Cardiovascular physiology',
    cards: [
      {
        front: 'Diastole',
        back: 'During ventricular diastole the ventricles relax and fill. The mitral and tricuspid valves are open.',
      },
      {
        front: 'Systole',
        back: 'During ventricular systole the ventricles contract. The aortic and pulmonary valves open once ventricular pressure exceeds arterial pressure.',
      },
      {
        front: 'Heart sounds',
        back: 'The first heart sound is the closure of the mitral and tricuspid valves. The second is the closure of the aortic and pulmonary valves.',
      },
    ],
  },
  {
    format: 'Markdown',
    deck: 'Cardiac conduction',
    cards: [
      {
        front: 'What sets the heart rate?',
        back: 'The SA node.',
      },
      {
        front: 'What delays the impulse between atria and ventricles?',
        back: 'The AV node.',
      },
      {
        front: 'What spreads the impulse through the ventricles?',
        back: 'The Purkinje fibres.',
      },
    ],
  },
] as const;

function renderDemo() {
  return render(
    <MemoryRouter>
      <HomeDemo />
    </MemoryRouter>
  );
}

function tab(name: string) {
  return screen.getByRole('tab', { name });
}

function panel() {
  return screen.getByRole('tabpanel');
}

function preview() {
  return within(panel()).getByRole('figure', {
    name: 'The card in Anki',
  });
}

function sourceItem(front: string, scope = screen.getByRole('tabpanel')) {
  return within(scope).getByRole('button', {
    name: (accessibleName) => accessibleName.includes(front),
  });
}

function selectionState(format: string) {
  return format === 'Notion' ? 'aria-expanded' : 'aria-current';
}

function expectActive(name: string) {
  const selected = tab(name);
  expect(selected).toHaveAttribute('aria-selected', 'true');
  expect(selected).toHaveAttribute('tabindex', '0');
  expect(selected).toHaveFocus();

  for (const other of screen.getAllByRole('tab')) {
    if (other === selected) continue;
    expect(other).toHaveAttribute('aria-selected', 'false');
    expect(other).toHaveAttribute('tabindex', '-1');
  }

  expect(panel()).toHaveAttribute('aria-labelledby', selected.id);
  expect(panel().id).toBe(selected.getAttribute('aria-controls'));
}

describe('HomeDemo', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders a named tablist with one selected tab and three paired panels', () => {
    renderDemo();

    const list = screen.getByRole('tablist', { name: 'Example notes' });
    const tabs = within(list).getAllByRole('tab');
    const panels = screen.getAllByRole('tabpanel', { hidden: true });

    expect(tabs.map((item) => item.textContent)).toEqual([
      'Notion',
      'PDF',
      'Markdown',
    ]);
    expect(panels).toHaveLength(3);
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    expect(tab('Notion')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Notion')).toHaveAttribute('tabindex', '0');
    expect(tab('PDF')).toHaveAttribute('tabindex', '-1');
    expect(tab('Markdown')).toHaveAttribute('tabindex', '-1');

    for (const item of tabs) {
      const controlled = item.getAttribute('aria-controls');
      expect(controlled).toBeTruthy();
      const linked = panels.find((element) => element.id === controlled);
      expect(linked).toHaveAttribute('aria-labelledby', item.id);
      if (item === tab('Notion')) {
        expect(linked).not.toHaveAttribute('hidden');
      } else {
        expect(linked).toHaveAttribute('hidden');
      }
    }
  });

  it('moves focus and selection with wrapping arrows, Home, and End', () => {
    renderDemo();
    tab('Notion').focus();
    expectActive('Notion');

    fireEvent.keyDown(tab('Notion'), { key: 'ArrowRight' });
    expectActive('PDF');

    fireEvent.keyDown(tab('PDF'), { key: 'ArrowRight' });
    expectActive('Markdown');

    fireEvent.keyDown(tab('Markdown'), { key: 'ArrowRight' });
    expectActive('Notion');

    fireEvent.keyDown(tab('Notion'), { key: 'ArrowLeft' });
    expectActive('Markdown');

    fireEvent.keyDown(tab('Markdown'), { key: 'Home' });
    expectActive('Notion');

    fireEvent.keyDown(tab('Notion'), { key: 'End' });
    expectActive('Markdown');

    fireEvent.keyDown(tab('Markdown'), { key: 'ArrowLeft' });
    expectActive('PDF');
  });

  it.each(EXAMPLES)(
    'shows the verified $format deck and every Basic card',
    ({ format, deck, cards }) => {
      renderDemo();
      fireEvent.click(tab(format));

      expect(screen.getByText(`${deck}.apkg · 3 cards`)).toBeInTheDocument();
      expect(within(panel()).getByText('Basic')).toBeInTheDocument();
      expect(
        within(panel()).getByText(deck, { selector: 'span' })
      ).toBeInTheDocument();

      for (const [index, card] of cards.entries()) {
        const item = sourceItem(card.front, panel());
        fireEvent.click(item);

        expect(item).toHaveAttribute(selectionState(format), 'true');
        expect(
          within(panel())
            .getAllByRole('button')
            .filter(
              (button) => button.getAttribute(selectionState(format)) === 'true'
            )
        ).toHaveLength(1);
        expect(within(preview()).getByText(card.front)).toBeInTheDocument();
        expect(within(preview()).getByText(card.back)).toBeInTheDocument();
        expect(within(preview()).getByText('Front')).toBeInTheDocument();
        expect(within(preview()).getByText('Back')).toBeInTheDocument();
        if ('detail' in card) {
          expect(within(preview()).getByText(card.detail)).toBeInTheDocument();
        }
        expect(screen.getByRole('status')).toHaveTextContent(
          `${index + 1} / 3`
        );
      }
    }
  );

  it('shows the PDF filename, page title, headings, and paragraphs', () => {
    renderDemo();
    fireEvent.click(tab('PDF'));

    expect(
      screen.getByText('Cardiovascular physiology.pdf')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'The cardiac cycle' })
    ).toBeInTheDocument();

    for (const card of EXAMPLES[1].cards) {
      const heading = sourceItem(card.front);
      expect(heading).toHaveTextContent(card.front);
      expect(heading).toHaveTextContent(card.back);
    }

    expect(
      screen.getByText(
        'Each heading becomes a card, with the text under it on the back.'
      )
    ).toBeInTheDocument();
  });

  it('shows Markdown source syntax without putting it on the card', () => {
    renderDemo();
    fireEvent.click(tab('Markdown'));

    expect(screen.getByText('Cardiac conduction.md')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '# Cardiac conduction' })
    ).toBeInTheDocument();

    for (const card of EXAMPLES[2].cards) {
      const item = sourceItem(card.front);
      expect(item).toHaveTextContent(`## ${card.front}`);
      expect(item).toHaveTextContent(card.back);
    }

    expect(preview()).not.toHaveTextContent('##');
    expect(
      screen.getByText(
        'Each ## heading becomes a card, with the line under it on the back.'
      )
    ).toBeInTheDocument();
  });

  it('opens only the selected Notion toggle', () => {
    renderDemo();

    const first = sourceItem(EXAMPLES[0].cards[0].front);
    const second = sourceItem(EXAMPLES[0].cards[1].front);

    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(first).toHaveTextContent('Axillary nerve');
    expect(second).not.toHaveTextContent('Radial nerve');

    fireEvent.click(second);

    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(first).not.toHaveTextContent('Axillary nerve');
    expect(second).toHaveAttribute('aria-expanded', 'true');
    expect(second).toHaveTextContent('Radial nerve');
    expect(preview()).toHaveTextContent('Radial nerve');
  });

  it('moves both panes with the navigator and announces the current card', () => {
    renderDemo();
    const next = screen.getByRole('button', { name: 'Next card' });
    const previous = screen.getByRole('button', { name: 'Previous card' });
    const status = screen.getByRole('status');

    expect(status).toHaveTextContent('Card 1 of 3');
    expect(status).toHaveTextContent('1 / 3');

    fireEvent.click(next);
    expect(status).toHaveTextContent('2 / 3');
    expect(preview()).toHaveTextContent('Radial nerve');
    expect(sourceItem(EXAMPLES[0].cards[1].front)).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    fireEvent.click(next);
    expect(status).toHaveTextContent('3 / 3');
    expect(preview()).toHaveTextContent('The flexor muscles of the upper arm');

    fireEvent.click(next);
    expect(status).toHaveTextContent('1 / 3');
    expect(preview()).toHaveTextContent('Axillary nerve');

    fireEvent.click(previous);
    expect(status).toHaveTextContent('3 / 3');

    fireEvent.click(previous);
    expect(status).toHaveTextContent('2 / 3');
  });

  it('resets to the first card whenever the selected format changes', () => {
    renderDemo();

    fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
    expect(screen.getByRole('status')).toHaveTextContent('2 / 3');

    fireEvent.click(tab('PDF'));
    expect(screen.getByRole('status')).toHaveTextContent('1 / 3');
    expect(preview()).toHaveTextContent('Diastole');

    fireEvent.click(sourceItem('Heart sounds'));
    expect(screen.getByRole('status')).toHaveTextContent('3 / 3');

    fireEvent.click(tab('Markdown'));
    expect(screen.getByRole('status')).toHaveTextContent('1 / 3');
    expect(preview()).toHaveTextContent('The SA node.');

    fireEvent.click(tab('Notion'));
    expect(screen.getByRole('status')).toHaveTextContent('1 / 3');
    expect(preview()).toHaveTextContent('Axillary nerve');
  });

  it('has no inert review controls or external media', () => {
    const { container } = renderDemo();

    expect(container.querySelector('img, iframe, video, audio')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /^(Again|Hard|Good|Easy)$/ })
    ).toBeNull();
  });
});

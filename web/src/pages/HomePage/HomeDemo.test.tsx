import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const TAB_NAMES = [
  'Basic',
  'Basic and reversed',
  'Cloze',
  'Overlapping cloze',
  'Type the answer',
  'Multiple choice',
  'Image occlusion',
] as const;

interface NoteTypeCase {
  tab: (typeof TAB_NAMES)[number];
  sourceTitle: string;
  sourceCount: string;
  cardCount: string;
  hint: string;
  frontReplacedOnReveal: boolean;
  cards: readonly { front: string; back: string }[];
}

const NOTE_TYPES: readonly NoteTypeCase[] = [
  {
    tab: 'Basic',
    sourceTitle: 'Notion page',
    sourceCount: '3 toggles',
    cardCount: '3 cards',
    hint: 'Select a toggle to see its card.',
    frontReplacedOnReveal: false,
    cards: CARDS.map((card) => ({ front: card.front, back: card.back })),
  },
  {
    tab: 'Basic and reversed',
    sourceTitle: 'Notion page',
    sourceCount: '1 toggle',
    cardCount: '2 cards',
    hint: 'With Basic and reversed on, each toggle makes a card both ways.',
    frontReplacedOnReveal: false,
    cards: [
      {
        front: 'Axillary nerve',
        back: 'Supplies the deltoid and teres minor',
      },
      {
        front: 'Supplies the deltoid and teres minor',
        back: 'Axillary nerve',
      },
    ],
  },
  {
    tab: 'Cloze',
    sourceTitle: 'Notion page',
    sourceCount: '1 toggle',
    cardCount: '2 cards',
    hint: 'With Cloze deletion on, inline code becomes a blank.',
    frontReplacedOnReveal: true,
    cards: [
      {
        front: 'The [...] nerve supplies the deltoid.',
        back: 'The axillary nerve supplies the deltoid.Roots C5 and C6.',
      },
      {
        front: 'The axillary nerve supplies the [...].',
        back: 'The axillary nerve supplies the deltoid.Roots C5 and C6.',
      },
    ],
  },
  {
    tab: 'Overlapping cloze',
    sourceTitle: 'Notion page',
    sourceCount: '1 toggle',
    cardCount: '5 cards',
    hint: 'With Overlapping cloze on, each list item gets a card.',
    frontReplacedOnReveal: true,
    cards: [
      { front: '[...]TrunksDivisionsCordsBranches', back: 'Roots' },
      { front: 'Roots[...]DivisionsCordsBranches', back: 'Trunks' },
      { front: 'RootsTrunks[...]CordsBranches', back: 'Divisions' },
      { front: 'RootsTrunksDivisions[...]Branches', back: 'Cords' },
      { front: 'RootsTrunksDivisionsCords[...]', back: 'Branches' },
    ],
  },
  {
    tab: 'Type the answer',
    sourceTitle: 'Notion page',
    sourceCount: '1 toggle',
    cardCount: '1 card',
    hint: 'With Treat bold text as input on, you type the bold word.',
    frontReplacedOnReveal: false,
    cards: [
      {
        front: 'Nerve that supplies the deltoid:',
        back: 'axillaryRoots C5 and C6.',
      },
    ],
  },
  {
    tab: 'Multiple choice',
    sourceTitle: 'Notion page',
    sourceCount: '1 toggle',
    cardCount: '1 card',
    hint: 'With Multiple choice questions (MCQ) on, the checked box is the answer.',
    frontReplacedOnReveal: true,
    cards: [
      {
        front:
          'Which nerve supplies the deltoid?ARadial nerveBAxillary nerveCMedian nerveDUlnar nerve',
        back: 'Correct answer',
      },
    ],
  },
  {
    tab: 'Image occlusion',
    sourceTitle: 'Image',
    sourceCount: '3 boxes',
    cardCount: '3 cards',
    hint: 'Draw a box over each label in the Image occlusion tool.',
    frontReplacedOnReveal: true,
    cards: [
      { front: 'Name the part under box 1.', back: 'Head' },
      { front: 'Name the part under box 2.', back: 'Surgical neck' },
      { front: 'Name the part under box 3.', back: 'Shaft' },
    ],
  },
];

function renderDemo() {
  return render(
    <MemoryRouter>
      <HomeDemo />
    </MemoryRouter>
  );
}

function source(name = 'Notion page') {
  return screen.getByRole('group', { name });
}

function preview() {
  return screen.getByRole('figure', { name: 'The card in Anki' });
}

function tabList() {
  return screen.getByRole('tablist', { name: 'Note types' });
}

function tab(name: string) {
  return within(tabList()).getByRole('tab', { name });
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

function frontFace() {
  const label = within(preview()).getByText('Front');
  if (label.parentElement == null) throw new Error('front face missing');
  return label.parentElement;
}

function expectSelection(index: number) {
  const buttons = within(source()).getAllByRole('button');
  expect(buttons).toHaveLength(3);
  expect(
    buttons.filter((button) => button.getAttribute('aria-expanded') === 'true')
  ).toHaveLength(1);

  for (const [position, card] of CARDS.entries()) {
    const button = toggle(position);
    const body = controlledElement(button);
    expect(button).not.toHaveAttribute('aria-current');
    expect(button).toHaveAttribute(
      'aria-expanded',
      position === index ? 'true' : 'false'
    );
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

function trackedEvents(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .filter(([url]) => url === '/api/events/track')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

describe('HomeDemo', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    await i18n.changeLanguage('en');
    fetchMock = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
    expectSelection(0);
  });

  it('lists every note type as a tab, with Basic selected and focusable', () => {
    renderDemo();
    const tabs = within(tabList()).getAllByRole('tab');

    expect(tabs.map((element) => element.textContent)).toEqual([...TAB_NAMES]);
    for (const [index, element] of tabs.entries()) {
      expect(element).toHaveAttribute('type', 'button');
      expect(element).toHaveAttribute(
        'aria-selected',
        index === 0 ? 'true' : 'false'
      );
      expect(element).toHaveAttribute('tabindex', index === 0 ? '0' : '-1');
    }

    const panel = screen.getByRole('tabpanel', { name: 'Basic' });
    for (const element of tabs) {
      expect(controlledElement(element)).toBe(panel);
    }
    expect(panel).toContainElement(source());
    expect(panel).toContainElement(preview());
  });

  it.each(NOTE_TYPES)(
    'shows the $tab sample note and every card it makes',
    ({
      tab: name,
      sourceTitle,
      sourceCount,
      cardCount,
      hint,
      frontReplacedOnReveal,
      cards,
    }) => {
      renderDemo();
      fireEvent.click(tab(name));

      expect(tab(name)).toHaveAttribute('aria-selected', 'true');
      expect(tab(name)).toHaveAttribute('tabindex', '0');
      expect(
        within(tabList())
          .getAllByRole('tab')
          .filter((element) => element.getAttribute('aria-selected') === 'true')
      ).toHaveLength(1);
      expect(screen.getByRole('tabpanel', { name })).toBeVisible();

      const sourcePanel = source(sourceTitle);
      expect(within(sourcePanel).getByText(sourceCount)).toBeVisible();
      expect(within(sourcePanel).getByText(hint)).toBeVisible();
      expect(within(preview()).getByText(name)).toBeVisible();
      expect(screen.getByText(cardCount)).toBeVisible();

      for (const [index, card] of cards.entries()) {
        expect(frontFace()).toBeVisible();
        expect(frontFace()).toHaveTextContent(card.front);
        const answer = controlledElement(showAnswer());
        expect(answer).not.toBeVisible();

        fireEvent.click(showAnswer());

        expect(answer).toBeVisible();
        expect(within(answer).getByText('Back')).toBeInTheDocument();
        expect(answer).toHaveTextContent(card.back);
        if (frontReplacedOnReveal) {
          expect(frontFace()).not.toBeVisible();
        } else {
          expect(frontFace()).toBeVisible();
        }

        if (cards.length > 1) {
          expect(screen.getByRole('status')).toHaveTextContent(
            `Card ${index + 1} of ${cards.length}`
          );
          fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
        }
      }

      if (cards.length === 1) {
        expect(screen.queryByRole('button', { name: 'Next card' })).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
      } else {
        expect(screen.getByRole('status')).toHaveTextContent(
          `Card 1 of ${cards.length}`
        );
      }
    }
  );

  it('marks the correct multiple choice option and only that one', () => {
    renderDemo();
    fireEvent.click(tab('Multiple choice'));
    fireEvent.click(showAnswer());

    const answer = controlledElement(
      within(preview()).getByRole('button', { name: 'Hide answer' })
    );
    const options = within(answer).getAllByRole('listitem');
    expect(options).toHaveLength(4);
    expect(
      options.filter((option) => option.textContent?.includes('Correct answer'))
    ).toEqual([options[1]]);
    expect(options[1]).toHaveTextContent('Axillary nerve');
  });

  it('shows the checked to-do in the multiple choice note', () => {
    renderDemo();
    fireEvent.click(tab('Multiple choice'));

    const items = within(source()).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Radial nerve',
      'Axillary nerve',
      'Median nerve',
      'Ulnar nerve',
    ]);
    const checked = within(source()).getAllByRole('img', { name: 'Checked' });
    expect(checked).toHaveLength(1);
    expect(items[1]).toContainElement(checked[0]);
  });

  it('lets you type an answer, then shows the bold word as the answer', () => {
    renderDemo();
    fireEvent.click(tab('Type the answer'));

    const field = within(frontFace()).getByRole('textbox', {
      name: 'Your answer',
    });
    fireEvent.change(field, { target: { value: 'radial' } });
    expect(field).toHaveValue('radial');
    expect(within(source()).getByText('axillary').tagName).toBe('STRONG');

    fireEvent.click(showAnswer());

    expect(
      within(frontFace()).queryByRole('textbox', { name: 'Your answer' })
    ).toBeNull();
    expect(
      within(controlledElement(showAnswerOrHide())).getByText('axillary')
    ).toBeVisible();
  });

  it('marks the cloze text as inline code in the Notion note', () => {
    renderDemo();
    fireEvent.click(tab('Cloze'));

    const code = source().querySelectorAll('code');
    expect([...code].map((element) => element.textContent)).toEqual([
      'axillary',
      'deltoid',
    ]);
  });

  it('labels the occlusion diagram and keeps its drawing decorative', () => {
    renderDemo();
    fireEvent.click(tab('Image occlusion'));

    const sourceImage = within(source('Image')).getByRole('img', {
      name: 'Diagram of the humerus',
    });
    expect(within(sourceImage).getByText('Surgical neck')).toBeVisible();
    for (const drawing of document.querySelectorAll('svg')) {
      expect(drawing).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('hides every label on the occlusion front and reveals only the asked one', () => {
    renderDemo();
    fireEvent.click(tab('Image occlusion'));
    const labels = ['Head', 'Surgical neck', 'Shaft'];

    for (const asked of labels) {
      const front = within(frontFace()).getByRole('img', {
        name: 'Diagram of the humerus',
      });
      for (const label of labels) {
        expect(within(front).getByText(label)).not.toBeVisible();
      }

      fireEvent.click(showAnswer());

      const answer = controlledElement(showAnswerOrHide());
      const back = within(answer).getByRole('img', {
        name: 'Diagram of the humerus',
      });
      for (const label of labels) {
        if (label === asked) {
          expect(within(back).getByText(label)).toBeVisible();
        } else {
          expect(within(back).getByText(label)).not.toBeVisible();
        }
      }
      fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
    }
  });

  it('moves between tabs with the arrow, Home and End keys', () => {
    renderDemo();
    tab('Basic').focus();

    const steps: [string, (typeof TAB_NAMES)[number]][] = [
      ['ArrowRight', 'Basic and reversed'],
      ['ArrowRight', 'Cloze'],
      ['ArrowLeft', 'Basic and reversed'],
      ['End', 'Image occlusion'],
      ['ArrowRight', 'Basic'],
      ['ArrowLeft', 'Image occlusion'],
      ['Home', 'Basic'],
    ];

    for (const [key, expected] of steps) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
      expect(document.activeElement).toBe(tab(expected));
      expect(tab(expected)).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tabpanel', { name: expected })).toBeVisible();
    }
  });

  it('ignores other keys on a tab', () => {
    renderDemo();
    tab('Basic').focus();

    fireEvent.keyDown(tab('Basic'), { key: 'ArrowDown' });
    fireEvent.keyDown(tab('Basic'), { key: 'a' });

    expect(document.activeElement).toBe(tab('Basic'));
    expect(tab('Basic')).toHaveAttribute('aria-selected', 'true');
  });

  it('starts each note type on its first card with the answer hidden', () => {
    renderDemo();
    fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
    fireEvent.click(showAnswer());

    fireEvent.click(tab('Image occlusion'));
    expect(screen.getByRole('status')).toHaveTextContent('Card 1 of 3');
    expect(controlledElement(showAnswer())).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
    fireEvent.click(tab('Basic'));
    expectSelection(0);
    expect(controlledElement(showAnswer())).not.toBeVisible();
  });

  it('records the note type a visitor switches to, once per switch', () => {
    renderDemo();

    fireEvent.click(tab('Basic'));
    fireEvent.click(tab('Cloze'));
    fireEvent.click(tab('Cloze'));
    tab('Cloze').focus();
    fireEvent.keyDown(tab('Cloze'), { key: 'ArrowRight' });

    expect(trackedEvents(fetchMock)).toEqual([
      {
        name: 'home_demo_note_type_selected',
        props: { note_type: 'cloze' },
      },
      {
        name: 'home_demo_note_type_selected',
        props: { note_type: 'overlapping_cloze' },
      },
    ]);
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

  it('mirrors the left-to-right drawings on right-to-left pages', () => {
    renderDemo();

    expect(screen.getByTestId('home-connector-horizontal')).toHaveAttribute(
      'data-rtl-mirror'
    );
    expect(screen.getByTestId('home-connector-vertical')).not.toHaveAttribute(
      'data-rtl-mirror'
    );
    for (const name of ['Previous card', 'Next card']) {
      const button = screen.getByRole('button', { name });
      expect(button.querySelector('svg')).toHaveAttribute('data-rtl-mirror');
    }
  });

  it.each(TAB_NAMES)(
    'has no inert review controls or external media on the %s tab',
    (name) => {
      const { container } = renderDemo();
      fireEvent.click(tab(name));

      expect(container.querySelector('img, iframe, video, audio')).toBeNull();
      expect(
        screen.queryByRole('button', { name: /^(Again|Hard|Good|Easy)$/ })
      ).toBeNull();
    }
  );
});

function showAnswerOrHide() {
  return within(preview()).getByRole('button', {
    name: /^(Show|Hide) answer$/,
  });
}

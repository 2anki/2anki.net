import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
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

const noLayouts: WordLayoutPrompt = {
  ...twoLayouts,
  layouts: [],
  best: null,
};

function pickerProps(
  overrides: Partial<React.ComponentProps<typeof WordLayoutPicker>> = {}
): React.ComponentProps<typeof WordLayoutPicker> {
  return {
    icon: null,
    filename: 'biology notes.docx',
    prompt: twoLayouts,
    plan: 'free',
    claudeOffered: false,
    aiProviderName: 'Anthropic',
    canRemember: true,
    busy: false,
    onMake: vi.fn(),
    onKeepAsIs: vi.fn(),
    onDifferentFile: vi.fn(),
    noFitOffer: <p>AI rescue block</p>,
    ...overrides,
  };
}

function renderPicker(
  overrides: Partial<React.ComponentProps<typeof WordLayoutPicker>> = {}
) {
  const props = pickerProps(overrides);
  render(
    <MemoryRouter>
      <WordLayoutPicker {...props} />
    </MemoryRouter>
  );
  return props;
}

const OPTION_1 = 'Each question, then its answer below it';
const OPTION_2 = 'Labels such as Question: and Answer:';
const TERM_DEFINITION = 'Term and definition on one line';
const CLAUDE = 'Let AI write the cards';
const REMEMBER = 'Remember this for my Word files';

describe('WordLayoutPicker', () => {
  beforeEach(() => trackMock.mockClear());

  it('lists the offered layouts in order with their sample cards, the best one chosen', () => {
    renderPicker();
    const radios = screen.getAllByRole('radio');
    expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual([
      `${OPTION_1}Term: Mitosis → Meaning: cell division`,
      `${OPTION_2}Mitosis → cell division`,
    ]);
    expect(screen.getByRole('radio', { name: OPTION_2 })).toBeChecked();
    expect(
      screen.getByRole('group', { name: 'How is your document written?' })
    ).toBeInTheDocument();
  });

  it('moves focus to the title when it appears', () => {
    renderPicker();
    expect(
      screen.getByText("We couldn't tell the questions from the answers")
    ).toHaveFocus();
  });

  it('shows the file name and the sample as text, never as markup', () => {
    renderPicker({
      filename: '<img src=x onerror=alert(1)>.docx',
      prompt: {
        ...twoLayouts,
        layouts: [
          {
            ...twoLayouts.layouts[0],
            sample: { front: '<b>bold</b>', back: '<script>x</script>' },
          },
        ],
        best: 'next-line',
      },
    });
    expect(
      screen.getByText('<img src=x onerror=alert(1)>.docx')
    ).toBeInTheDocument();
    expect(screen.getByText('<b>bold</b>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
  });

  it('says how many cards would have nothing on the back', () => {
    renderPicker();
    expect(
      screen.getByText(/would make 12 cards with nothing on the back/)
    ).toBeInTheDocument();
  });

  it('puts every layout in one radio group, so the arrow keys move between them', () => {
    renderPicker({ claudeOffered: true });
    const names = new Set(
      screen.getAllByRole('radio').map((radio) => radio.getAttribute('name'))
    );
    expect(names.size).toBe(1);
  });

  it('offers Claude last only when the account can use it', () => {
    renderPicker({ claudeOffered: true });
    const names = screen
      .getAllByRole('radio')
      .map(
        (radio) => radio.closest('label')?.querySelector('span')?.textContent
      );
    expect(names.at(-1)).toContain(CLAUDE);
  });

  it('names the AI provider the account picked in the AI option', () => {
    renderPicker({ claudeOffered: true, aiProviderName: 'OpenAI' });

    expect(
      screen.getByText("Uses AI credits. Your document goes to OpenAI's API.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Anthropic/)).toBeNull();
  });

  it('asks for a new pick instead of naming a stored company that is gone', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <WordLayoutPicker
            {...pickerProps({
              claudeOffered: true,
              aiProviderName: 'Mistral AI',
              aiProviders: {
                offered: ['anthropic', 'openai'],
                chosen: 'mistral',
              },
            })}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(
      screen.getByText(
        "The AI provider you picked isn't available right now. Pick another one to keep using AI."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Mistral/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'AI provider. Change' })
    ).toBeInTheDocument();
  });

  it.each([
    {
      how: 'picks the AI option again',
      turnOn: () =>
        fireEvent.click(screen.getByRole('radio', { name: /^Let AI/ })),
    },
    { how: 'turns AI on on the page', pageAiOn: true },
  ])(
    'stops saying uploads are without AI once the person $how',
    async ({ turnOn, pageAiOn = false }) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })))
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
        localStorage.clear();
      });
      const queryClient = new QueryClient();
      const picker = (
        chosen: string | null,
        aiProviderName: string,
        uploadAiOn = false
      ) => (
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <WordLayoutPicker
              {...pickerProps({
                claudeOffered: true,
                aiProviderName,
                aiProviders: { offered: ['anthropic', 'openai'], chosen },
                uploadAiOn,
              })}
            />
          </MemoryRouter>
        </QueryClientProvider>
      );
      const { rerender } = render(picker(null, 'Anthropic'));
      fireEvent.click(screen.getByRole('button', { name: /^Change AI/ }));
      fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(/AI is off/)
      );
      await act(async () => rerender(picker('openai', 'OpenAI')));
      expect(screen.getByRole('status')).toHaveTextContent(/AI is off/);

      turnOn?.();
      rerender(picker('openai', 'OpenAI', pageAiOn));

      expect(screen.getByRole('status')).toHaveTextContent(
        /^Saved\. OpenAI writes your AI cards from now on\.$/
      );
    }
  );

  it('offers term and definition after line breaks and before Claude, with a sample from the file', () => {
    const onMake = vi.fn();
    renderPicker({
      claudeOffered: true,
      onMake,
      prompt: {
        ...twoLayouts,
        layouts: [
          twoLayouts.layouts[0],
          {
            layout: 'line-break',
            cards: 6,
            filled: 4,
            sample: { front: 'Mitosis - cell division', back: 'Meiosis' },
          },
          {
            layout: 'term-definition',
            cards: 12,
            filled: 12,
            sample: { front: 'Mitosis', back: 'cell division' },
          },
        ],
        best: 'term-definition',
      },
    });
    expect(
      screen
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent)
    ).toEqual([
      `${OPTION_1}Term: Mitosis → Meaning: cell division`,
      'Question and answer in one paragraph, on separate linesMitosis - cell division → Meiosis',
      `${TERM_DEFINITION}Mitosis → cell division`,
      `${CLAUDE}Uses AI credits. Your document goes to Anthropic's API.`,
    ]);
    const option = screen.getByRole('radio', { name: TERM_DEFINITION });
    expect(option).toBeChecked();
    expect(option).toHaveAccessibleDescription(/^Mitosis.*cell division$/);
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    expect(onMake).toHaveBeenCalledWith('term-definition', false);
    expect(trackMock).toHaveBeenCalledWith(
      'word_layout_chosen',
      expect.objectContaining({ layout: 'term-definition', preselected: true })
    );
  });

  it('names a saved term and definition layout that did not fit', () => {
    renderPicker({
      prompt: { ...twoLayouts, savedLayout: 'term-definition' },
    });
    expect(
      screen.getByText(
        "Your saved choice, Term and definition on one line, didn't fit this document."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Remember this instead' })
    ).toBeInTheDocument();
  });

  it('hides Claude for an account that cannot use it', () => {
    renderPicker({ claudeOffered: false });
    expect(screen.queryByRole('radio', { name: CLAUDE })).toBeNull();
  });

  it('disables remembering when Claude is chosen', () => {
    renderPicker({ claudeOffered: true });
    fireEvent.click(screen.getByRole('radio', { name: CLAUDE }));
    expect(screen.getByRole('checkbox', { name: REMEMBER })).toBeDisabled();
  });

  it('hides the remember box for a signed-out visitor', () => {
    renderPicker({ canRemember: false, plan: 'anon' });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(
      screen.queryByText('Change it any time in Card options.')
    ).toBeNull();
  });

  it('says the saved choice did not fit and offers to remember another', () => {
    renderPicker({ prompt: { ...twoLayouts, savedLayout: 'line-break' } });
    expect(
      screen.getByText(
        "Your saved choice, Question and answer in one paragraph, on separate lines, didn't fit this document."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Remember this instead' })
    ).toBeInTheDocument();
  });

  it('tells a free account that only the deck counts', () => {
    renderPicker({ plan: 'free' });
    expect(
      screen.getByText(
        'Only the deck you make counts toward your monthly limit.'
      )
    ).toBeInTheDocument();
  });

  it.each(['anon', 'paying'] as const)(
    'leaves the limit line out for %s',
    (plan) => {
      renderPicker({ plan });
      expect(
        screen.queryByText(
          'Only the deck you make counts toward your monthly limit.'
        )
      ).toBeNull();
    }
  );

  it('makes the deck with the chosen layout and the remember choice', () => {
    const props = renderPicker();
    fireEvent.click(screen.getByRole('checkbox', { name: REMEMBER }));
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    expect(props.onMake).toHaveBeenCalledWith('labels', true);
    expect(trackMock).toHaveBeenCalledWith('word_layout_chosen', {
      layout: 'labels',
      preselected: true,
      remembered: true,
      plan: 'free',
    });
  });

  it('never remembers Claude', () => {
    const props = renderPicker({ claudeOffered: true });
    fireEvent.click(screen.getByRole('checkbox', { name: REMEMBER }));
    fireEvent.click(screen.getByRole('radio', { name: CLAUDE }));
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    expect(props.onMake).toHaveBeenCalledWith('claude', false);
  });

  it('shows the busy label and blocks a second press while it works', () => {
    const props = renderPicker({ busy: true });
    const button = screen.getByRole('button', { name: 'Making your deck' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(props.onMake).not.toHaveBeenCalled();
  });

  it('records what it offered once', () => {
    renderPicker({ claudeOffered: true, plan: 'paying' });
    expect(
      trackMock.mock.calls.filter(
        ([name]) => name === 'word_layout_choice_shown'
      )
    ).toEqual([
      [
        'word_layout_choice_shown',
        {
          offered: ['next-line', 'labels'],
          preselected: 'labels',
          claude_offered: true,
          plan: 'paying',
        },
      ],
    ]);
  });

  it('downloads the deck as it is or starts over', () => {
    const props = renderPicker();
    fireEvent.click(
      screen.getByRole('button', { name: 'Download it as it is' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Try a different file' })
    );
    expect(props.onKeepAsIs).toHaveBeenCalledTimes(1);
    expect(props.onDifferentFile).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith('word_layout_kept_as_is', {
      plan: 'free',
    });
    expect(trackMock).toHaveBeenCalledWith('word_layout_different_file', {
      plan: 'free',
    });
  });

  describe('when only the layout that pairs any two paragraphs fits', () => {
    const onlyNextLine: WordLayoutPrompt = {
      ...twoLayouts,
      layouts: [twoLayouts.layouts[0]],
      best: 'next-line',
    };

    it('chooses nothing and says why the button waits', () => {
      const props = renderPicker({ prompt: onlyNextLine });
      expect(screen.getByRole('radio', { name: OPTION_1 })).not.toBeChecked();
      const button = screen.getByRole('button', { name: 'Make my deck' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(
        'Choose how your document is written first.'
      );
      button.focus();
      expect(button).toHaveFocus();
      fireEvent.click(button);
      expect(props.onMake).not.toHaveBeenCalled();
      expect(trackMock).toHaveBeenCalledWith(
        'word_layout_choice_shown',
        expect.objectContaining({ preselected: null })
      );
    });

    it('makes the deck once the person picks it', () => {
      const props = renderPicker({ prompt: onlyNextLine });
      fireEvent.click(screen.getByRole('radio', { name: OPTION_1 }));
      const button = screen.getByRole('button', { name: 'Make my deck' });
      expect(button).not.toHaveAttribute('aria-disabled');
      expect(
        screen.queryByText('Choose how your document is written first.')
      ).toBeNull();
      fireEvent.click(button);
      expect(props.onMake).toHaveBeenCalledWith('next-line', false);
      expect(trackMock).toHaveBeenCalledWith(
        'word_layout_chosen',
        expect.objectContaining({ layout: 'next-line', preselected: false })
      );
    });

    it('still chooses it when it wins over another layout that fits', () => {
      renderPicker({ prompt: { ...twoLayouts, best: 'next-line' } });
      expect(screen.getByRole('radio', { name: OPTION_1 })).toBeChecked();
    });
  });

  it('shows Image for a side that is only whitespace around a picture', () => {
    renderPicker({
      prompt: {
        ...twoLayouts,
        layouts: [
          {
            ...twoLayouts.layouts[1],
            sample: { front: ' \n ', back: 'The patella' },
          },
        ],
        best: 'labels',
      },
    });
    expect(
      screen.getByRole('radio', { name: OPTION_2 }).closest('label')
        ?.textContent
    ).toBe(`${OPTION_2}Image → The patella`);
  });

  it('shows Image for a side of the sample that is only a picture', () => {
    renderPicker({
      prompt: {
        ...twoLayouts,
        layouts: [
          {
            ...twoLayouts.layouts[1],
            sample: { front: 'Which bone is shown?', back: '' },
          },
        ],
        best: 'labels',
      },
    });
    expect(
      screen.getByRole('radio', { name: OPTION_2 }).closest('label')
        ?.textContent
    ).toBe(`${OPTION_2}Which bone is shown? → Image`);
  });

  describe('when no layout fits', () => {
    it('asks nothing and offers the deck as it is first', () => {
      const props = renderPicker({ prompt: noLayouts });
      const title = screen.getByText(
        "We couldn't find the answers in this document"
      );
      expect(title).toHaveFocus();
      expect(screen.queryByRole('radio')).toBeNull();
      expect(screen.queryByRole('group')).toBeNull();
      const buttons = screen.getAllByRole('button');
      expect(buttons[0]).toHaveTextContent('Download it as it is');
      fireEvent.click(buttons[0]);
      expect(props.onKeepAsIs).toHaveBeenCalledTimes(1);
      expect(trackMock).toHaveBeenCalledWith('word_layout_kept_as_is', {
        plan: 'free',
      });
    });

    it('says how to write the document so the answers land on the back', () => {
      renderPicker({ prompt: noLayouts });
      expect(
        screen.getByText(
          'To put the answers on the back, make each question a heading (Heading 1 or Heading 2 in Word) and write its answer under it, then upload it again.'
        )
      ).toBeInTheDocument();
      const docs = screen.getByRole('link', {
        name: 'How 2anki reads Word files',
      });
      expect(docs).toHaveAttribute(
        'href',
        '/documentation/reference/file-formats/'
      );
      fireEvent.click(docs);
      expect(trackMock).toHaveBeenCalledWith('word_layout_docs_opened', {
        plan: 'free',
      });
    });

    it('keeps a different file one tap away and the offer below it', () => {
      const props = renderPicker({ prompt: noLayouts });
      expect(screen.getByText('AI rescue block')).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', { name: 'Try a different file' })
      );
      expect(props.onDifferentFile).toHaveBeenCalledTimes(1);
    });

    it('says the deck is on its way and takes no second tap while it is', () => {
      const props = renderPicker({ prompt: noLayouts, busy: true });
      const making = screen.getByRole('button', { name: 'Making your deck' });
      expect(making).toBeDisabled();
      fireEvent.click(making);
      expect(props.onKeepAsIs).not.toHaveBeenCalled();
    });
  });
});

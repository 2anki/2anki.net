import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiProvidersSession } from '../../lib/aiProvider/aiProviders';
import { resetSessionAiProviderForTests } from '../../lib/data_layer/aiConsent';
import { AiProviderChange } from './AiProviderChange';
import { AiProviderLine } from './AiProviderLine';

const TWO_OFFERED: AiProvidersSession = {
  offered: ['anthropic', 'openai'],
  chosen: null,
};

let fetchMock: ReturnType<typeof vi.fn>;
let putStatus = 200;
let sessionAnswer: unknown = {};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type LineProps = Omit<ComponentProps<typeof AiProviderLine>, 'aiProviders'>;

function SessionLine(props: Readonly<LineProps>) {
  const { data } = useQuery<{ aiProviders: AiProvidersSession | null }>({
    queryKey: ['userLocals'],
    enabled: false,
  });
  return <AiProviderLine {...props} aiProviders={data?.aiProviders} />;
}

function renderLine(
  aiProviders: AiProvidersSession | null,
  disabled = false,
  onLabelClick = vi.fn(),
  aiOn = false
) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(['userLocals'], { aiProviders });
  queryClient.setQueryData(['aiGift', true], {
    state: 'claimed',
    switchOnByDefault: true,
  });
  const tree = (isDisabled: boolean, aiOn: boolean) => (
    <QueryClientProvider client={queryClient}>
      <label htmlFor="file">
        <SessionLine aiOn={aiOn} disabled={isDisabled} />
      </label>
      <input id="file" type="checkbox" onClick={onLabelClick} />
    </QueryClientProvider>
  );
  const { rerender } = render(tree(disabled, aiOn));
  return {
    queryClient,
    onLabelClick,
    setDisabled: (next: boolean) => rerender(tree(next, aiOn)),
    setAiOn: (next: boolean) => rerender(tree(disabled, next)),
  };
}

const trigger = () => screen.getByRole('button', { name: /^Change AI/ });
const openai = () => screen.getByRole('radio', { name: /OpenAI/ });

beforeEach(() => {
  putStatus = 200;
  sessionAnswer = {};
  resetSessionAiProviderForTests();
  localStorage.clear();
  fetchMock = vi.fn((url: string) =>
    Promise.resolve(
      url === '/api/users/ai-provider'
        ? jsonResponse(putStatus, {
            code: putStatus === 400 ? 'ai_provider_not_offered' : undefined,
            offered: ['anthropic', 'openai'],
            chosen: 'openai',
          })
        : jsonResponse(
            200,
            url === '/api/users/debug/locals' ? sessionAnswer : {}
          )
    )
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('AiProviderChange', () => {
  it.each([
    ['no session', null],
    ['one provider', { offered: ['anthropic'], chosen: null }],
    [
      'a stored choice no longer offered, one left',
      { offered: ['anthropic'], chosen: 'openai' },
    ],
  ])('shows nothing with %s', (_label, session) => {
    renderLine(session);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/API to write the cards/)).toBeNull();
  });

  it('opens the picker in place and gives focus back on Done', () => {
    renderLine(TWO_OFFERED);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('radiogroup', { name: 'AI provider' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it('closes on Escape from an option and gives focus back', () => {
    renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    openai().focus();
    fireEvent.keyDown(openai(), { key: 'Escape' });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it('never activates the label it sits in', () => {
    const { onLabelClick } = renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByText('AI provider'));
    expect(onLabelClick).not.toHaveBeenCalled();
  });

  it('closes and cannot be opened while a request is running', () => {
    const { setDisabled } = renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    setDisabled(true);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(trigger()).toBeDisabled();
  });

  it('turns upload AI off for the new company before the session names it', async () => {
    localStorage.setItem('claude-ai-flashcards', 'true');
    const { queryClient } = renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(openai());

    await waitFor(() =>
      expect(queryClient.getQueryData(['userLocals'])).toEqual({
        aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
      })
    );
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
    expect(localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/);
    expect(queryClient.getQueryData(['aiGift', true])).toEqual({
      state: 'claimed',
      switchOnByDefault: false,
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Saved. OpenAI writes your AI cards from now on. AI is off for uploads until you turn it on again. A single image still uses AI.'
    );
  });

  it('stops saying uploads are without AI once the person turns AI on again', async () => {
    const { setAiOn } = renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(openai());
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(/AI is off/)
    );

    setAiOn(true);

    expect(screen.getByRole('status')).toHaveTextContent(
      /^Saved\. OpenAI writes your AI cards from now on\.$/
    );
  });

  it('says when saving failed and keeps the company and the consent', async () => {
    putStatus = 500;
    sessionAnswer = { aiProviders: TWO_OFFERED };
    localStorage.setItem('claude-ai-flashcards', 'true');
    const { queryClient } = renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(openai());

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        /^Couldn't save your choice\. Check your connection and try again\.$/
      )
    );
    expect(queryClient.getQueryData(['userLocals'])).toEqual({
      aiProviders: TWO_OFFERED,
    });
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('true');
  });

  it('says saved and turns AI off when the save went through but its answer was lost', async () => {
    putStatus = 500;
    sessionAnswer = { aiProviders: { ...TWO_OFFERED, chosen: 'openai' } };
    localStorage.setItem('claude-ai-flashcards', 'true');
    renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(openai());

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Saved. OpenAI writes your AI cards from now on.'
      )
    );
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
  });

  it('turns AI off when neither the save nor the session can be read', async () => {
    putStatus = 500;
    localStorage.setItem('claude-ai-flashcards', 'true');
    renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(openai());

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        "Couldn't save your choice. Check your connection and try again. AI is off for uploads until you turn it on again. A single image still uses AI."
      )
    );
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
  });

  it('keeps saying what happened when a refusal leaves one company, and goes away on Done', async () => {
    putStatus = 400;
    const { queryClient } = renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(openai());
    await screen.findByText(/^That provider isn't available/);
    act(() => {
      queryClient.setQueryData(['userLocals'], {
        aiProviders: { offered: ['anthropic'], chosen: null },
      });
    });

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'That provider is no longer available. You’re still using Anthropic.'
      )
    );
    expect(screen.queryByRole('radiogroup')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('names the company in an open panel when a session read leaves only that one', async () => {
    const { queryClient } = renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    act(() => {
      queryClient.setQueryData(['userLocals'], {
        aiProviders: { offered: ['anthropic'], chosen: null },
      });
    });

    await waitFor(() => expect(screen.queryByRole('radiogroup')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent(
      /^Anthropic writes your AI cards\.$/
    );
  });

  it('turns image quizzes off with the rest of the AI choice', async () => {
    localStorage.setItem('image-quiz-html-to-anki', 'true');
    renderLine(TWO_OFFERED);
    fireEvent.click(trigger());
    fireEvent.click(openai());

    await waitFor(() =>
      expect(localStorage.getItem('image-quiz-html-to-anki')).toBe('false')
    );
  });

  it('asks for a new pick instead of naming a stored company that is gone', () => {
    renderLine({ offered: ['anthropic', 'openai'], chosen: 'mistral' });

    expect(
      screen.getByText(
        "The AI provider you picked isn't available right now. Pick another one to keep using AI."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/goes to Mistral/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'AI provider. Change' })
    ).toHaveTextContent('Change');
  });

  it('names no company on the chat button when the stored one is gone', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AiProviderChange
          aiProviders={{ offered: ['anthropic', 'openai'], chosen: 'mistral' }}
          trigger="company"
        />
      </QueryClientProvider>
    );

    expect(
      screen.getByRole('button', { name: 'AI provider. Change' })
    ).toHaveTextContent('AI provider');
    expect(screen.queryByText(/Mistral/)).toBeNull();
  });
});

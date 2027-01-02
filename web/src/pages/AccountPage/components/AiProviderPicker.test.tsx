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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiProviderPickerShown,
  type AiProvidersSession,
} from '../../../lib/aiProvider/aiProviders';
import { AiProviderPicker } from './AiProviderPicker';

const TWO_OFFERED: AiProvidersSession = {
  offered: ['anthropic', 'openai'],
  chosen: null,
};

let fetchMock: ReturnType<typeof vi.fn>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function providerPuts() {
  return fetchMock.mock.calls.filter(
    ([url]) => url === '/api/users/ai-provider'
  );
}

function trackedEvents() {
  return fetchMock.mock.calls
    .filter(([url]) => url === '/api/events/track')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

function CachedPicker({
  initial,
  observerOnly,
}: {
  readonly initial: AiProvidersSession;
  readonly observerOnly: boolean;
}) {
  const { data } = useQuery({
    queryKey: ['userLocals'],
    initialData: { user: { id: 1 }, aiProviders: initial },
    enabled: observerOnly,
    staleTime: Infinity,
    queryFn: () =>
      new Promise<{ user: { id: number }; aiProviders: AiProvidersSession }>(
        () => {}
      ),
  });
  if (observerOnly)
    return <output>{data.aiProviders?.chosen ?? 'anthropic'}</output>;
  return <AiProviderPicker key={data.user.id} aiProviders={data.aiProviders} />;
}

function renderPicker(aiProviders: AiProvidersSession) {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const tree = (key: number, observerOnly = false) => (
    <QueryClientProvider client={queryClient}>
      <CachedPicker
        key={key}
        initial={aiProviders}
        observerOnly={observerOnly}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(tree(0));
  return {
    invalidate,
    remount: () => rerender(tree(1)),
    leave: () => rerender(tree(1, true)),
    session: () => queryClient.getQueryData(['userLocals']),
    refresh: (session: AiProvidersSession | null, userId = 1) =>
      queryClient.setQueryData(['userLocals'], {
        user: {
          id: userId,
          chat_consent_at: null,
          chat_consent_provider: null,
        },
        aiProviders: session,
      }),
  };
}

beforeEach(() => {
  fetchMock = vi.fn((url: string) =>
    Promise.resolve(
      url === '/api/users/ai-provider'
        ? jsonResponse(200, {
            offered: ['anthropic', 'openai'],
            chosen: 'openai',
          })
        : jsonResponse(200, {})
    )
  );
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('aiProviderPickerShown', () => {
  it.each([
    ['no session', null, false],
    ['only Anthropic offered', { offered: ['anthropic'], chosen: null }, false],
    [
      'only Anthropic offered, Anthropic chosen',
      { offered: ['anthropic'], chosen: 'anthropic' },
      false,
    ],
    ['two offered', TWO_OFFERED, true],
    [
      'a stored choice that is no longer offered',
      { offered: ['anthropic'], chosen: 'openai' },
      true,
    ],
  ])('%s', (_label, session, shown) => {
    expect(aiProviderPickerShown(session)).toBe(shown);
  });
});

describe('AiProviderPicker', () => {
  it('lists each offered provider with its company, Anthropic chosen by default', () => {
    renderPicker(TWO_OFFERED);

    expect(
      screen.getByRole('radio', { name: /Claude \(Anthropic\)/ })
    ).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /OpenAI/ })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(screen.getByText('Made by OpenAI.')).toBeInTheDocument();
    expect(screen.queryByText(/Gemini|Mistral/)).toBeNull();
    expect(screen.queryByText(/\$|per card/i)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Anthropic writes your AI cards.'
    );
  });

  it('offers the providers as one choice named by its title', () => {
    renderPicker(TWO_OFFERED);

    const group = screen.getByRole('radiogroup', { name: 'AI provider' });
    expect(group).toContainElement(
      screen.getByRole('radio', { name: /OpenAI/ })
    );
  });

  it('lets you compare the offered providers before choosing, without a save', () => {
    renderPicker(TWO_OFFERED);
    const details = screen.getByRole('button', { name: 'Provider details' });
    const maker = screen.getByText('Made by OpenAI.');
    expect(details).toHaveAttribute('aria-expanded', 'false');
    expect(maker).not.toBeVisible();
    expect(
      screen.getByRole('radio', { name: 'OpenAI' })
    ).toHaveAccessibleDescription('Made by OpenAI.');
    fireEvent.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(maker).toBeVisible();
    expect(screen.getByText(/Processed in the United States/)).toBeVisible();
    expect(screen.queryByText(/Gemini|Mistral/)).toBeNull();
    fireEvent.click(details);
    expect(maker).not.toBeVisible();
    expect(providerPuts()).toEqual([]);
    expect(trackedEvents()).toEqual([]);
  });

  it('keeps focus on the picked option while the choice saves and sends it once', async () => {
    let answer: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation((url: string) =>
      url === '/api/users/ai-provider'
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(jsonResponse(200, {}))
    );
    renderPicker(TWO_OFFERED);
    const openai = screen.getByRole('radio', { name: /OpenAI/ });
    openai.focus();

    fireEvent.click(openai);
    fireEvent.click(
      screen.getByRole('radio', { name: /Claude \(Anthropic\)/ })
    );

    expect(openai).not.toBeDisabled();
    expect(openai).toHaveAttribute('aria-disabled', 'true');
    expect(openai).not.toBeChecked();
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Saving your choice');
    expect(openai).toHaveFocus();
    expect(providerPuts()).toHaveLength(1);
    answer(
      jsonResponse(200, { offered: ['anthropic', 'openai'], chosen: 'openai' })
    );
    await waitFor(() => expect(openai).toBeChecked());
    expect(openai).toHaveAttribute('aria-disabled', 'false');
    expect(screen.getByRole('radiogroup')).toHaveAttribute(
      'aria-busy',
      'false'
    );
  });

  it('keeps the refreshed session authoritative if the saved provider disappears', async () => {
    const { refresh } = renderPicker(TWO_OFFERED);
    const openai = screen.getByRole('radio', { name: 'OpenAI' });
    fireEvent.click(openai);
    await waitFor(() => expect(openai).toBeChecked());

    refresh({ offered: ['anthropic', 'gemini'], chosen: 'openai' });
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Pick another one')
    );
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    expect(screen.getByRole('radio', { name: /Claude/ })).toHaveAttribute(
      'tabindex',
      '0'
    );

    refresh({ offered: ['anthropic', 'gemini'], chosen: 'gemini' });
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Gemini/ })).toBeChecked()
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Google writes your AI cards.'
    );
    expect(providerPuts()).toHaveLength(1);
  });

  it('keeps the latest save when the first session refresh arrives during the second save', async () => {
    const { refresh } = renderPicker(TWO_OFFERED);
    const openai = screen.getByRole('radio', { name: 'OpenAI' });
    const claude = screen.getByRole('radio', { name: /Claude/ });
    fireEvent.click(openai);
    await waitFor(() => expect(openai).toBeChecked());

    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    fireEvent.click(claude);
    await waitFor(() => expect(providerPuts()).toHaveLength(2));
    refresh({ offered: ['anthropic', 'openai', 'gemini'], chosen: 'openai' });
    const gemini = await screen.findByRole('radio', { name: /Gemini/ });
    expect(openai).toBeChecked();
    finish(jsonResponse(200, { ...TWO_OFFERED, chosen: 'anthropic' }));
    await waitFor(() => expect(claude).toBeChecked());
    expect(gemini).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Saved. Anthropic');

    refresh({ ...TWO_OFFERED, chosen: 'openai' });
    await waitFor(() => expect(openai).toBeChecked());
    expect(providerPuts()).toHaveLength(2);
  });

  it.each([true, false])(
    'publishes a confirmed choice to the next screen while revalidating (partial session %s)',
    async (partial) => {
      const { leave, invalidate, refresh, session } = renderPicker(TWO_OFFERED);
      let finish: (response: Response) => void = () => undefined;
      fetchMock.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          })
      );
      fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
      await waitFor(() => expect(providerPuts()).toHaveLength(1));
      if (partial) refresh(null);
      leave();
      expect(screen.getByRole('status')).toHaveTextContent('anthropic');
      finish(jsonResponse(200, { ...TWO_OFFERED, chosen: 'openai' }));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('openai')
      );
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['userLocals'] });
      expect(session()).toMatchObject({
        aiProviders: {
          offered: partial ? ['openai'] : TWO_OFFERED.offered,
          chosen: 'openai',
        },
      });
      expect(trackedEvents()).toEqual([
        { name: 'ai_provider_selected', props: { provider: 'openai' } },
      ]);
    }
  );

  it('ignores an old page response after a new page has saved a different choice', async () => {
    const { refresh, remount, invalidate, session } = renderPicker(TWO_OFFERED);
    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await waitFor(() => expect(providerPuts()).toHaveLength(1));

    refresh({ ...TWO_OFFERED, chosen: 'openai' });
    remount();
    expect(screen.getByRole('radio', { name: 'OpenAI' })).toBeChecked();
    const claude = screen.getByRole('radio', { name: /Claude/ });
    fireEvent.click(claude);
    await waitFor(() => expect(claude).toBeChecked());
    finish(jsonResponse(200, { ...TWO_OFFERED, chosen: 'openai' }));
    await waitFor(() =>
      expect(
        invalidate.mock.calls.filter(
          ([filters]) => filters?.queryKey?.[0] === 'userLocals'
        )
      ).toHaveLength(2)
    );
    expect(session()).toMatchObject({ aiProviders: { chosen: 'anthropic' } });
    expect(claude).toBeChecked();
    expect(trackedEvents()).toEqual([
      { name: 'ai_provider_selected', props: { provider: 'anthropic' } },
    ]);
  });

  it('uses an earlier confirmed save if the newer request failed', async () => {
    const { remount, session } = renderPicker({
      offered: ['anthropic', 'openai', 'gemini'],
      chosen: null,
    });
    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await waitFor(() => expect(providerPuts()).toHaveLength(1));
    remount();
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    fireEvent.click(screen.getByRole('radio', { name: /Gemini/ }));
    await screen.findByText(/Couldn't save your choice/);
    finish(jsonResponse(200, { ...TWO_OFFERED, chosen: 'openai' }));
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'OpenAI' })).toBeChecked()
    );
    expect(session()).toMatchObject({ aiProviders: { chosen: 'openai' } });
    expect(trackedEvents()).toEqual([
      { name: 'ai_provider_selected', props: { provider: 'openai' } },
    ]);
  });

  it('does not put a previous user’s saved choice or consent in a replacement session', async () => {
    const { refresh, invalidate, session } = renderPicker(TWO_OFFERED);
    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await waitFor(() => expect(providerPuts()).toHaveLength(1));
    refresh({ ...TWO_OFFERED, chosen: 'anthropic' }, 2);
    finish(jsonResponse(200, { ...TWO_OFFERED, chosen: 'openai' }));
    await waitFor(() => expect(invalidate).toHaveBeenCalled());
    expect(session()).toMatchObject({
      user: { id: 2, chat_consent_at: null, chat_consent_provider: null },
      aiProviders: { chosen: 'anthropic' },
    });
    expect(screen.getByRole('radio', { name: /Claude/ })).toBeChecked();
    expect(trackedEvents()).toEqual([]);
  });

  it('saves a pick, says so, records the event and refreshes the session', async () => {
    const { invalidate } = renderPicker(TWO_OFFERED);

    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Saved. OpenAI writes your AI cards from now on.'
      )
    );
    expect(
      providerPuts().map(([, init]) => ({
        method: (init as RequestInit).method,
        body: JSON.parse(String((init as RequestInit).body)),
      }))
    ).toEqual([{ method: 'PUT', body: { provider: 'openai' } }]);
    expect(screen.getByRole('radio', { name: /OpenAI/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(trackedEvents()).toEqual([
      { name: 'ai_provider_selected', props: { provider: 'openai' } },
    ]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['userLocals'] });
  });

  it('turns upload AI off when the company changes', async () => {
    localStorage.setItem('claude-ai-flashcards', 'true');
    renderPicker(TWO_OFFERED);

    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'AI is off for uploads until you turn it on again.'
      )
    );
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
  });

  it('keeps saying uploads are without AI after the saved label fades', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPicker(TWO_OFFERED);
      fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
      expect(await screen.findByText('Saved')).toBeVisible();

      await act(() => vi.advanceTimersByTimeAsync(3500));

      expect(screen.queryByText('Saved')).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent(
        'OpenAI writes your AI cards. AI is off for uploads until you turn it on again.'
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('turns upload AI off when a late answer no longer belongs to the newest save', async () => {
    const { remount } = renderPicker(TWO_OFFERED);
    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await waitFor(() => expect(providerPuts()).toHaveLength(1));
    remount();
    fetchMock.mockResolvedValueOnce(jsonResponse(200, {}));
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'OpenAI' })).toBeChecked()
    );
    localStorage.setItem('claude-ai-flashcards', 'true');

    finish(jsonResponse(200, { ...TWO_OFFERED, chosen: 'openai' }));

    await waitFor(() =>
      expect(localStorage.getItem('claude-ai-flashcards')).toBe('false')
    );
  });

  it('does not send a request for the provider already chosen', () => {
    renderPicker(TWO_OFFERED);

    fireEvent.click(
      screen.getByRole('radio', { name: /Claude \(Anthropic\)/ })
    );

    expect(providerPuts()).toEqual([]);
  });

  it('says the provider is not available when the server refuses it, and records nothing', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse(400, {
          code: 'ai_provider_not_offered',
          message: 'not offered',
        })
      )
    );
    const { invalidate } = renderPicker(TWO_OFFERED);

    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        "That provider isn't available right now. Pick another one."
      )
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['userLocals'] });
    expect(
      screen.getByRole('radio', { name: /Claude \(Anthropic\)/ })
    ).toHaveAttribute('aria-checked', 'true');
    expect(trackedEvents()).toEqual([]);
  });

  it('clears a refusal when a new session confirms the option was restored and chosen', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(400, { code: 'ai_provider_not_offered' })
    );
    const { refresh } = renderPicker(TWO_OFFERED);
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
    await screen.findByText(/Pick another one/);
    refresh({ offered: ['anthropic'], chosen: null });
    await screen.findByText(/still using Anthropic/);
    refresh({ ...TWO_OFFERED, chosen: 'openai' });
    expect(await screen.findByRole('radio', { name: 'OpenAI' })).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent(
      'OpenAI writes your AI cards.'
    );
    expect(screen.queryByText(/Pick another one/)).toBeNull();
  });

  it('says the save failed when the request does not go through', async () => {
    fetchMock.mockImplementation(() =>
      Promise.reject(new TypeError('offline'))
    );
    renderPicker(TWO_OFFERED);

    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        "Couldn't save your choice. Check your connection and try again."
      )
    );
  });

  it('asks for a new pick when the stored provider is no longer offered', () => {
    renderPicker({ offered: ['anthropic'], chosen: 'openai' });

    expect(screen.getByRole('status')).toHaveTextContent(
      "The AI provider you picked isn't available right now. Pick another one to keep using AI."
    );
    expect(
      screen.getByRole('radio', { name: /Claude \(Anthropic\)/ })
    ).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('radio', { name: /OpenAI/ })).toBeNull();
  });

  it('moves focus and the choice with the arrow keys, tabbing only into the checked option', async () => {
    renderPicker(TWO_OFFERED);
    const claude = screen.getByRole('radio', { name: /Claude \(Anthropic\)/ });
    const openai = screen.getByRole('radio', { name: /OpenAI/ });
    expect(claude).toHaveAttribute('tabindex', '0');
    expect(openai).toHaveAttribute('tabindex', '-1');

    claude.focus();
    fireEvent.keyDown(claude, { key: 'ArrowDown' });

    expect(openai).toHaveFocus();
    await waitFor(() => expect(openai).toHaveAttribute('aria-checked', 'true'));
    expect(providerPuts()).toHaveLength(1);
    expect(openai).toHaveAttribute('tabindex', '0');
    expect(claude).toHaveAttribute('tabindex', '-1');
  });

  it('puts the first option in the tab order when no offered option is checked', () => {
    renderPicker({ offered: ['anthropic', 'openai'], chosen: 'mistral' });

    expect(
      screen.getByRole('radio', { name: /Claude \(Anthropic\)/ })
    ).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: /OpenAI/ })).toHaveAttribute(
      'tabindex',
      '-1'
    );
  });

  it('moves left to the next provider in a right-to-left layout', async () => {
    const previousDir = document.documentElement.dir;
    document.documentElement.dir = 'rtl';
    try {
      renderPicker({
        offered: ['anthropic', 'openai', 'gemini', 'mistral'],
        chosen: null,
      });
      const openai = screen.getByRole('radio', { name: 'OpenAI' });
      fireEvent.keyDown(screen.getByRole('radio', { name: /Claude/ }), {
        key: 'ArrowLeft',
      });
      expect(openai).toHaveFocus();
      await waitFor(() => expect(openai).toBeChecked());
      expect(providerPuts()).toHaveLength(1);
    } finally {
      document.documentElement.dir = previousDir;
    }
  });
});

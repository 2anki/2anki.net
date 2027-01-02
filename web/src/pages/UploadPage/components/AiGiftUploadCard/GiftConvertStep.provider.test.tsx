import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import type { AiProvidersSession } from '../../../../lib/aiProvider/aiProviders';
import { saveAiProvider } from '../../../../lib/aiProvider/aiProviderSave';
import { turnOffUploadAi } from '../../../../lib/data_layer/aiChoice';
import { GiftConvertStep } from './GiftConvertStep';

vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));

const NOTES = [new File(['x'], 'notes.txt')];
const estimate = () => Promise.resolve(5);

function step(aiProviders: AiProvidersSession | null, onConvert = vi.fn()) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <GiftConvertStep
        files={NOTES}
        creditsLeft={100}
        aiProviders={aiProviders}
        switchOnByDefault
        onConvert={onConvert}
        onRemove={vi.fn()}
        estimate={estimate}
      />
    </QueryClientProvider>
  );
}

const TWO: AiProvidersSession = {
  offered: ['anthropic', 'openai'],
  chosen: null,
};

describe('GiftConvertStep AI provider', () => {
  it('shows no change with one provider', async () => {
    render(step({ offered: ['anthropic'], chosen: null }));
    expect(await screen.findByRole('switch')).toBeChecked();
    expect(screen.queryByRole('button', { name: /^Change AI/ })).toBeNull();
  });

  it('turns the switch off for the new company and keeps the chosen file', async () => {
    const onConvert = vi.fn();
    const { rerender } = render(step(TWO, onConvert));
    expect(await screen.findByRole('switch')).toBeChecked();
    expect(screen.getByText(/goes to Anthropic's API/)).toBeInTheDocument();

    await act(async () => {
      rerender(step({ ...TWO, chosen: 'openai' }, onConvert));
    });

    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));
    expect(onConvert).toHaveBeenCalledWith(false, false);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByText(/goes to OpenAI's API/)).toBeInTheDocument();
  });

  it('turns the switch off after a switch away and back', async () => {
    render(step(TWO));
    expect(await screen.findByRole('switch')).toBeChecked();
    act(() => turnOffUploadAi());
    expect(screen.getByRole('switch')).not.toBeChecked();
  });

  it('cannot send with AI while the company is being saved', async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url === '/api/users/ai-provider'
          ? new Promise<Response>((resolve) => {
              answer = resolve;
            })
          : Promise.resolve(new Response('{}', { status: 200 }))
      )
    );
    try {
      const onConvert = vi.fn();
      render(step(TWO, onConvert));
      expect(await screen.findByRole('switch')).toBeChecked();
      let saving: Promise<unknown> = Promise.resolve();
      act(() => {
        saving = saveAiProvider(new QueryClient(), TWO, 'openai');
      });
      const make = screen.getByRole('button', { name: 'Make my deck' });
      expect(make).toBeDisabled();

      await act(async () => {
        answer(new Response('{}', { status: 200 }));
        await saving;
      });
      expect(make).toBeEnabled();
      fireEvent.click(make);
      expect(onConvert.mock.calls).toEqual([[false, false]]);
    } finally {
      vi.unstubAllGlobals();
      localStorage.clear();
    }
  });
});

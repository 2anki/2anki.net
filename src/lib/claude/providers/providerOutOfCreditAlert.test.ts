import { vi } from 'vitest';

import { createProviderOutOfCreditAlert } from './providerOutOfCreditAlert';

const HOUR = 60 * 60_000;

function setup() {
  let clock = 1_000_000;
  const sendAlert = vi.fn().mockResolvedValue(undefined);
  const { alert } = createProviderOutOfCreditAlert({
    sendAlert,
    now: () => clock,
  });
  return {
    alert,
    sendAlert,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('the out-of-credit ops alert', () => {
  it('emails ops the first time a provider runs out', async () => {
    const { alert, sendAlert } = setup();

    await alert('openai');

    expect(sendAlert).toHaveBeenCalledTimes(1);
    expect(sendAlert).toHaveBeenCalledWith(
      '[2anki] openai is out of API credit',
      expect.stringContaining('Repeats within the next 3 hours are suppressed.')
    );
  });

  it('stays quiet for the same provider within three hours', async () => {
    const { alert, sendAlert, advance } = setup();

    await alert('openai');
    advance(3 * HOUR - 1);
    await alert('openai');

    expect(sendAlert).toHaveBeenCalledTimes(1);
  });

  it('emails again once three hours have passed', async () => {
    const { alert, sendAlert, advance } = setup();

    await alert('openai');
    advance(3 * HOUR);
    await alert('openai');

    expect(sendAlert).toHaveBeenCalledTimes(2);
  });

  it('throttles each provider on its own', async () => {
    const { alert, sendAlert } = setup();

    await alert('openai');
    await alert('gemini');

    expect(sendAlert.mock.calls.map(([subject]) => subject)).toEqual([
      '[2anki] openai is out of API credit',
      '[2anki] gemini is out of API credit',
    ]);
  });

  it('swallows a failed email so the user still gets the provider answer', async () => {
    const { alert, sendAlert } = setup();
    sendAlert.mockRejectedValueOnce(new Error('SendGrid down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(alert('openai')).resolves.toBeUndefined();

    expect(console.error).toHaveBeenCalledWith(
      '[ai-provider] out-of-credit alert failed',
      { provider: 'openai', error: 'SendGrid down' }
    );
  });
});

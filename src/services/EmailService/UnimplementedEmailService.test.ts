import { vi } from 'vitest';
import { UnimplementedEmailService } from './EmailService';

describe('UnimplementedEmailService.sendConfirmEmailNotice', () => {
  it('reports the notice as not sent', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await expect(
      new UnimplementedEmailService().sendConfirmEmailNotice(
        'learner@example.com'
      )
    ).resolves.toBe(false);

    info.mockRestore();
  });
});

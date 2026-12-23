import fs from 'node:fs';
import path from 'node:path';

import {
  EmailService,
  UnimplementedEmailService,
} from './services/EmailService/EmailService';

describe('the abandoned-checkout email is retired', () => {
  it.each([
    ['EmailService', EmailService],
    ['UnimplementedEmailService', UnimplementedEmailService],
  ])('%s has no abandoned-checkout sender', (_name, service) => {
    expect(Object.getOwnPropertyNames(service.prototype)).not.toContain(
      'sendAbandonedCheckoutRecoveryEmail'
    );
  });

  it('ships no abandoned-checkout template', () => {
    expect(
      fs.existsSync(
        path.join(
          __dirname,
          'services/EmailService/templates/abandoned-checkout-recovery.html'
        )
      )
    ).toBe(false);
  });
});

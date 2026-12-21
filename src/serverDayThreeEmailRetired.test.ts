import fs from 'node:fs';
import path from 'node:path';

import {
  EmailService,
  UnimplementedEmailService,
} from './services/EmailService/EmailService';

const serverSource = fs.readFileSync(path.join(__dirname, 'server.ts'), 'utf8');

describe('the day-three re-engagement email is retired', () => {
  it.each(['scheduleReEngagementEmails', "'reengagement'"])(
    'server.ts schedules no re-engagement batch (%s)',
    (wiring) => {
      expect(serverSource).not.toContain(wiring);
    }
  );

  it.each(['inactivity', 'pause_resume', 'pass_ending'])(
    'server.ts still schedules the %s email batch',
    (campaign) => {
      expect(serverSource).toContain(
        `eventsRepo.lastEventAt('email_batch_sent', '${campaign}')`
      );
    }
  );

  it.each([
    ['EmailService', EmailService],
    ['UnimplementedEmailService', UnimplementedEmailService],
  ])('%s has no day-three sender', (_name, service) => {
    expect(Object.getOwnPropertyNames(service.prototype)).not.toContain(
      'sendReEngagementEmail'
    );
  });

  it('ships no day-three template', () => {
    expect(
      fs.existsSync(
        path.join(
          __dirname,
          'services/EmailService/templates/re-engagement.html'
        )
      )
    ).toBe(false);
  });
});

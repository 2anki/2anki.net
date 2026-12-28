import fs from 'node:fs';
import path from 'node:path';

import { MARKED_SESSIONS_MIGRATION } from './CheckAccountDeletionProofUseCase';

describe('MARKED_SESSIONS_MIGRATION', () => {
  it('names a migration that ships with this build', () => {
    const migrations = fs.readdirSync(
      path.join(__dirname, '..', '..', '..', 'migrations')
    );

    expect(migrations).toContain(MARKED_SESSIONS_MIGRATION);
  });
});

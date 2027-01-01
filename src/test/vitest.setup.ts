import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach } from 'vitest';

import {
  failOnBlockedConnections,
  installOutboundNetworkGuard,
} from './blockOutboundNetwork';
import { notionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';
import { errorEmailThrottle } from '../lib/debug/errorEmailThrottle';
import {
  readAiProviderChoicesFromDatabase,
  readAiProviderChoicesFromMemory,
} from './fakes/aiProviderChoices';

process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'workspaces');

installOutboundNetworkGuard();
afterEach(failOnBlockedConnections);
afterEach(() => notionTokenCooldowns.clear());
afterEach(() => errorEmailThrottle.clear());
beforeEach(readAiProviderChoicesFromMemory);
afterEach(readAiProviderChoicesFromDatabase);
afterAll(failOnBlockedConnections);

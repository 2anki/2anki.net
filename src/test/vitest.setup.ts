import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach } from 'vitest';

import {
  failOnBlockedConnections,
  installOutboundNetworkGuard,
} from './blockOutboundNetwork';
import { notionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';
import { errorEmailThrottle } from '../lib/debug/errorEmailThrottle';

process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'workspaces');

installOutboundNetworkGuard();
afterEach(failOnBlockedConnections);
afterEach(() => notionTokenCooldowns.clear());
afterEach(() => errorEmailThrottle.clear());
afterAll(failOnBlockedConnections);

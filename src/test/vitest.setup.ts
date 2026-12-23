import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach } from 'vitest';

import {
  failOnBlockedConnections,
  installOutboundNetworkGuard,
} from './blockOutboundNetwork';
import { notionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';

process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'workspaces');

installOutboundNetworkGuard();
afterEach(failOnBlockedConnections);
afterEach(() => notionTokenCooldowns.clear());
afterAll(failOnBlockedConnections);

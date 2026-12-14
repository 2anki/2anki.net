import { beforeEach, describe, expect, it } from 'vitest';

import { captureConnectorClaim } from './connectorClaim';

const claim = '42.9999999999.abcDEF_-abcDEF_-abcDEF';

describe('captureConnectorClaim', () => {
  beforeEach(() => {
    sessionStorage.clear();
    history.replaceState(null, '', '/pricing?ref=mcp');
  });

  it('takes the claim out of the address and keeps it for the tab', () => {
    history.replaceState(null, '', `/pricing?ref=mcp#claim_uid=${claim}`);

    expect(captureConnectorClaim()).toBe(claim);
    expect(location.hash).toBe('');
    expect(location.search).toBe('?ref=mcp');
    expect(captureConnectorClaim()).toBe(claim);
  });

  it('drops an expired claim', () => {
    history.replaceState(null, '', '/pricing#claim_uid=42.1000000000.abc');

    expect(captureConnectorClaim()).toBeNull();
    expect(location.hash).toBe('');
  });

  it('leaves another fragment alone', () => {
    history.replaceState(null, '', '/pricing#auto-sync');

    expect(captureConnectorClaim()).toBeNull();
    expect(location.hash).toBe('#auto-sync');
  });
});

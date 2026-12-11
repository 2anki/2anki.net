import { purchaseTransactionId } from './purchaseTransactionId';

describe('purchaseTransactionId', () => {
  it('is the SHA-256 hex digest of the Checkout Session id', () => {
    expect(purchaseTransactionId('cs_test_abc123')).toBe(
      '71d330da3cfb1ee326a53caf267549d271d8e50b7eb2fd31641ec44295d205c1'
    );
  });

  it('gives the same id for the same purchase on every call, so reports de-duplicate', () => {
    expect(purchaseTransactionId('cs_test_1')).toBe(
      purchaseTransactionId('cs_test_1')
    );
    expect(purchaseTransactionId('cs_test_1')).not.toBe(
      purchaseTransactionId('cs_test_2')
    );
  });

  it('does not carry the session id, which unlocks an anonymous pass', () => {
    expect(purchaseTransactionId('cs_test_1')).not.toContain('cs_test');
  });
});

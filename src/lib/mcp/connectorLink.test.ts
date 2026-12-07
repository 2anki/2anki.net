import {
  connectorArmFor,
  connectorArmForOwner,
  connectorOriginEventProps,
  connectorOriginMetadata,
  connectorPricingReturnPath,
  readConnectorCheckoutOrigin,
  readConnectorOriginMetadata,
  parseConnectorArm,
  parseConnectorLimitKind,
  parseIsoDate,
  readConnectorLinkParams,
} from './connectorLink';

describe('connectorArmForOwner', () => {
  it.each([
    ['42', 'b'],
    ['41', 'a'],
    ['owner-9', 'a'],
    ['', 'a'],
    ['0', 'a'],
    ['-2', 'a'],
    ['4.0', 'b'],
    ['4.5', 'a'],
  ])('puts connector owner %j in arm %s', (owner, arm) => {
    expect(connectorArmForOwner(owner)).toBe(arm);
  });

  it('gives the same owner the same arm on every call', () => {
    const arms = Array.from({ length: 5 }, () => connectorArmForOwner('1234'));
    expect(new Set(arms)).toEqual(new Set(['b']));
  });
});

describe('connectorArmFor', () => {
  it.each([
    [2, 'b'],
    [10, 'b'],
    [1, 'a'],
    [7, 'a'],
    [null, 'a'],
  ] as const)('puts user %s in arm %s', (userId, arm) => {
    expect(connectorArmFor(userId)).toBe(arm);
  });
});

describe('parseConnectorLimitKind', () => {
  it.each(['partial', 'held', 'limit', 'photo'])('accepts %s', (kind) => {
    expect(parseConnectorLimitKind(kind)).toBe(kind);
  });

  it.each([null, '', 'PARTIAL', 'partial ', 'other', 'toString', '__proto__'])(
    'rejects %j',
    (value) => {
      expect(parseConnectorLimitKind(value)).toBeNull();
    }
  );
});

describe('parseConnectorArm', () => {
  it.each(['a', 'b'])('accepts %s', (arm) => {
    expect(parseConnectorArm(arm)).toBe(arm);
  });

  it.each([null, '', 'A', 'c', 'ab', 'constructor'])('rejects %j', (value) => {
    expect(parseConnectorArm(value)).toBeNull();
  });
});

describe('parseIsoDate', () => {
  it.each(['2026-11-25', '2028-02-29', '2026-01-01'])('accepts %s', (date) => {
    expect(parseIsoDate(date)).toBe(date);
  });

  it.each([
    null,
    '',
    '2026-13-40',
    '2026-02-30',
    '2027-02-29',
    '2026-00-10',
    '2026-11-25T00:00:00Z',
    '26-11-25',
    '2026-1-5',
    ' 2026-11-25',
    '2026-11-25\n',
  ])('rejects %j', (value) => {
    expect(parseIsoDate(value)).toBeNull();
  });
});

describe('readConnectorLinkParams', () => {
  it('reads every valid parameter', () => {
    expect(
      readConnectorLinkParams(
        new URLSearchParams('ref=mcp&k=partial&a=b&held_until=2026-11-25')
      )
    ).toEqual({
      kind: 'partial',
      arm: 'b',
      heldUntil: '2026-11-25',
      returned: false,
    });
  });

  it('returns null for each missing or invalid parameter', () => {
    expect(
      readConnectorLinkParams(
        new URLSearchParams('ref=mcp&k=upgrade&a=z&held_until=2026-13-40')
      )
    ).toEqual({ kind: null, arm: null, heldUntil: null, returned: false });
  });

  it('reads the first value of a repeated parameter', () => {
    expect(
      readConnectorLinkParams(new URLSearchParams('k=held&k=evil&a=a&a=b'))
    ).toEqual({ kind: 'held', arm: 'a', heldUntil: null, returned: false });
  });

  it('does not decode a value into a second parameter', () => {
    expect(
      readConnectorLinkParams(new URLSearchParams('k=partial%26a%3Db'))
    ).toEqual({ kind: null, arm: null, heldUntil: null, returned: false });
  });

  it('reads exactly one r=1 as a sign-in return', () => {
    expect(
      readConnectorLinkParams(new URLSearchParams('ref=mcp&k=held&a=b&r=1'))
        .returned
    ).toBe(true);
  });

  it.each(['r=2', 'r=', 'r=1&r=1', 'r=1&r=2', 'r=true', 'R=1', ''])(
    'does not read %j as a sign-in return',
    (query) => {
      expect(
        readConnectorLinkParams(new URLSearchParams(`ref=mcp&${query}`))
          .returned
      ).toBe(false);
    }
  );
});

describe('readConnectorCheckoutOrigin', () => {
  it('reads the kind, the arm and the saved-until date a checkout was started with', () => {
    expect(
      readConnectorCheckoutOrigin({
        k: 'held',
        a: 'b',
        held_until: '2026-11-09',
      })
    ).toEqual({ kind: 'held', arm: 'b', heldUntil: '2026-11-09' });
  });

  it('keeps a connector arrival whose labels were dropped or mangled', () => {
    expect(
      readConnectorCheckoutOrigin({
        k: 'evil',
        a: 'c',
        held_until: '2026-13-40',
        user: 42,
      })
    ).toEqual({ kind: null, arm: null, heldUntil: null });
    expect(readConnectorCheckoutOrigin({})).toEqual({
      kind: null,
      arm: null,
      heldUntil: null,
    });
  });

  it.each([undefined, null, 'mcp', 1, true, ['held', 'b']])(
    'reads %j as no connector arrival',
    (value) => {
      expect(readConnectorCheckoutOrigin(value)).toBeUndefined();
    }
  );

  it('ignores values that are not strings', () => {
    expect(
      readConnectorCheckoutOrigin({ k: ['held'], a: { b: 1 }, held_until: 1 })
    ).toEqual({ kind: null, arm: null, heldUntil: null });
  });
});

describe('connectorPricingReturnPath', () => {
  it('is the bare plans page when the checkout did not start from a connector arrival', () => {
    expect(connectorPricingReturnPath(undefined)).toBe('/pricing');
  });

  it('keeps ref, kind, arm and the saved-until date, and marks the visit as a return', () => {
    expect(
      connectorPricingReturnPath({
        kind: 'partial',
        arm: 'b',
        heldUntil: '2026-11-09',
      })
    ).toBe('/pricing?ref=mcp&k=partial&a=b&held_until=2026-11-09&r=1');
  });

  it('keeps ref alone when the labels were dropped', () => {
    expect(
      connectorPricingReturnPath({ kind: null, arm: null, heldUntil: null })
    ).toBe('/pricing?ref=mcp&r=1');
  });

  it('is read back as a return, so a cancelled checkout is not counted as a new arrival', () => {
    const path = connectorPricingReturnPath({
      kind: 'held',
      arm: 'a',
      heldUntil: null,
    });
    expect(
      readConnectorLinkParams(new URLSearchParams(path.split('?')[1]))
    ).toEqual({ kind: 'held', arm: 'a', heldUntil: null, returned: true });
  });
});

describe('connector origin labels', () => {
  it('names the kind and arm for Stripe metadata and for events', () => {
    const origin = { kind: 'limit', arm: 'b', heldUntil: null } as const;
    expect(connectorOriginMetadata(origin)).toEqual({
      connector_kind: 'limit',
      connector_arm: 'b',
    });
    expect(connectorOriginEventProps(origin)).toEqual({
      limit_kind: 'limit',
      arm: 'b',
    });
  });

  it('adds nothing without a connector arrival or without labels', () => {
    expect(connectorOriginMetadata(undefined)).toEqual({});
    expect(connectorOriginEventProps(undefined)).toEqual({});
    expect(
      connectorOriginEventProps({ kind: null, arm: null, heldUntil: null })
    ).toEqual({});
  });

  it('reads the labels back from Stripe metadata and drops anything else', () => {
    expect(
      connectorOriginEventProps(
        readConnectorOriginMetadata({
          connector_kind: 'held',
          connector_arm: 'a',
        })
      )
    ).toEqual({ limit_kind: 'held', arm: 'a' });
    expect(
      connectorOriginEventProps(
        readConnectorOriginMetadata({
          connector_kind: 'evil',
          connector_arm: '',
        })
      )
    ).toEqual({});
    expect(connectorOriginEventProps(readConnectorOriginMetadata({}))).toEqual(
      {}
    );
  });
});

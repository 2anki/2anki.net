export type ConnectorLimitKind = 'partial' | 'held' | 'limit' | 'photo';

export type ConnectorArm = 'a' | 'b';

export const CONNECTOR_REF = 'mcp';
export const CONNECTOR_RETURN_MARKER = 'r';
export const CONNECTOR_RETURN_VALUE = '1';

const LIMIT_KINDS: ReadonlySet<string> = new Set<ConnectorLimitKind>([
  'partial',
  'held',
  'limit',
  'photo',
]);

const ARMS: ReadonlySet<string> = new Set<ConnectorArm>(['a', 'b']);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function connectorArmFor(userId: number | null): ConnectorArm {
  return userId != null && userId % 2 === 0 ? 'b' : 'a';
}

export function connectorArmForOwner(owner: string): ConnectorArm {
  const userId = Number(owner);
  return connectorArmFor(
    Number.isInteger(userId) && userId > 0 ? userId : null
  );
}

export function parseConnectorLimitKind(
  value: string | null
): ConnectorLimitKind | null {
  return value != null && LIMIT_KINDS.has(value)
    ? (value as ConnectorLimitKind)
    : null;
}

export function parseConnectorArm(value: string | null): ConnectorArm | null {
  return value != null && ARMS.has(value) ? (value as ConnectorArm) : null;
}

export function parseIsoDate(value: string | null): string | null {
  const match = value == null ? null : ISO_DATE.exec(value);
  if (match == null) {
    return null;
  }
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const isRealDate =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  return isRealDate ? match[0] : null;
}

export interface ConnectorLinkParams {
  kind: ConnectorLimitKind | null;
  arm: ConnectorArm | null;
  heldUntil: string | null;
  returned: boolean;
}

export function readConnectorLinkParams(
  params: URLSearchParams
): ConnectorLinkParams {
  return {
    kind: parseConnectorLimitKind(params.get('k')),
    arm: parseConnectorArm(params.get('a')),
    heldUntil: parseIsoDate(params.get('held_until')),
    returned: isConnectorReturn(params),
  };
}

function isConnectorReturn(params: URLSearchParams): boolean {
  const markers = params.getAll(CONNECTOR_RETURN_MARKER);
  return markers.length === 1 && markers[0] === CONNECTOR_RETURN_VALUE;
}

export interface ConnectorCheckoutOrigin {
  kind: ConnectorLimitKind | null;
  arm: ConnectorArm | null;
  heldUntil: string | null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

// A checkout started from a connector arrival says so with an object holding
// the link's labels. Each label is checked against its fixed set, so nothing
// the browser sends reaches Stripe metadata, an event or a URL unvalidated.
export function readConnectorCheckoutOrigin(
  value: unknown
): ConnectorCheckoutOrigin | undefined {
  if (typeof value !== 'object' || value == null || Array.isArray(value)) {
    return undefined;
  }
  const labels = value as Record<string, unknown>;
  return {
    kind: parseConnectorLimitKind(stringOrNull(labels.k)),
    arm: parseConnectorArm(stringOrNull(labels.a)),
    heldUntil: parseIsoDate(stringOrNull(labels.held_until)),
  };
}

// Where a cancelled checkout returns to. The return marker keeps the visit
// from being counted as a new arrival from the chat.
export function connectorPricingReturnPath(
  origin: ConnectorCheckoutOrigin | undefined
): string {
  if (origin == null) {
    return '/pricing';
  }
  const params = new URLSearchParams({ ref: CONNECTOR_REF });
  if (origin.kind != null) {
    params.set('k', origin.kind);
  }
  if (origin.arm != null) {
    params.set('a', origin.arm);
  }
  if (origin.heldUntil != null) {
    params.set('held_until', origin.heldUntil);
  }
  params.set(CONNECTOR_RETURN_MARKER, CONNECTOR_RETURN_VALUE);
  return `/pricing?${params.toString()}`;
}

export function connectorOriginMetadata(
  origin: ConnectorCheckoutOrigin | undefined
): Record<string, string | undefined> {
  return {
    connector_kind: origin?.kind ?? undefined,
    connector_arm: origin?.arm ?? undefined,
  };
}

export function readConnectorOriginMetadata(
  metadata: Record<string, string | undefined>
): ConnectorCheckoutOrigin {
  return {
    kind: parseConnectorLimitKind(metadata.connector_kind ?? null),
    arm: parseConnectorArm(metadata.connector_arm ?? null),
    heldUntil: null,
  };
}

export function connectorOriginEventProps(
  origin: ConnectorCheckoutOrigin | undefined
): { limit_kind?: ConnectorLimitKind; arm?: ConnectorArm } {
  return {
    ...(origin?.kind == null ? {} : { limit_kind: origin.kind }),
    ...(origin?.arm == null ? {} : { arm: origin.arm }),
  };
}

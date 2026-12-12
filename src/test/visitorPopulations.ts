import { types } from 'node:util';

export const VISITOR_POPULATIONS = [
  'signed-out',
  'free',
  'free-over-limit',
  'throwaway-email',
  'comp',
  'pro',
  'pass',
  'ios-subscriber',
  'auto-sync',
  'lifetime',
  'ops',
] as const;

export type VisitorPopulation = (typeof VISITOR_POPULATIONS)[number];

export const VISITOR_CALLERS = ['web', 'mcp', 'ios'] as const;

export type VisitorCaller = (typeof VISITOR_CALLERS)[number];

export const VISITOR_SOURCES = ['upload', 'notion'] as const;

export type VisitorSource = (typeof VISITOR_SOURCES)[number];

export type SkipReason = `unreachable: ${string}`;

export type AxisSkips<K extends string> = Partial<Record<K, SkipReason>>;

export type PopulationSkips = AxisSkips<VisitorPopulation>;

const SKIP_PREFIX = 'unreachable: ';
const MIN_REASON_WORDS = 3;

function reasonWords(reason: string): number {
  return reason.slice(SKIP_PREFIX.length).trim().split(/\s+/).filter(Boolean)
    .length;
}

export class UntypedSkipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UntypedSkipError';
  }
}

function isPlainObject(value: unknown): value is object {
  if (value === null || typeof value !== 'object' || types.isProxy(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function skipReasonFor(skip: object, key: string | symbol): string {
  const descriptor = Object.getOwnPropertyDescriptor(skip, key);
  if (
    typeof key !== 'string' ||
    descriptor == null ||
    descriptor.enumerable !== true ||
    !('value' in descriptor)
  ) {
    throw new UntypedSkipError(
      'a skip must be a plain object of enumerable string keys'
    );
  }
  const reason: unknown = descriptor.value;
  if (
    typeof reason !== 'string' ||
    !reason.startsWith(SKIP_PREFIX) ||
    reasonWords(reason) < MIN_REASON_WORDS
  ) {
    throw new UntypedSkipError(
      `skip for "${key}" needs "${SKIP_PREFIX}<why, at least ${MIN_REASON_WORDS} words>"`
    );
  }
  return reason;
}

function validatedSkipKeys(
  known: ReadonlySet<string>,
  skip: unknown
): Set<string> {
  if (!isPlainObject(skip)) {
    throw new UntypedSkipError('a skip must be a plain object');
  }
  const skipped = new Set<string>();
  for (const key of Reflect.ownKeys(skip)) {
    skipReasonFor(skip, key);
    const value = String(key);
    if (!known.has(value)) {
      throw new UntypedSkipError(`skip names "${value}", not on the axis`);
    }
    skipped.add(value);
  }
  return skipped;
}

export function coverAxis<K extends string>(
  axis: readonly K[],
  skip: AxisSkips<K> = {}
): K[] {
  const skipped = validatedSkipKeys(new Set<string>(axis), skip);
  const covered = axis.filter((value) => !skipped.has(value));
  if (covered.length === 0) {
    throw new UntypedSkipError('every value on the axis is skipped');
  }
  return covered;
}

export function coveredPopulations(skip: PopulationSkips = {}) {
  return coverAxis(VISITOR_POPULATIONS, skip);
}

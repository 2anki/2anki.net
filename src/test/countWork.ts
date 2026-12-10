import * as cheerio from 'cheerio';
import { NodeWithChildren } from 'domhandler';

interface Tally {
  steps: number;
  counting: boolean;
}

type Restore = () => void;

const SCANNED_ARRAY_METHODS = [
  'includes',
  'indexOf',
  'lastIndexOf',
  'splice',
] as const;

type ScannedArrayMethod = (typeof SCANNED_ARRAY_METHODS)[number];

function forwardStart(length: number, from: unknown): number {
  const index = Math.trunc(Number(from ?? 0)) || 0;
  if (index < 0) return Math.max(length + index, 0);
  return Math.min(index, length);
}

function backwardStart(length: number, args: unknown[]): number {
  if (args.length < 2) return length - 1;
  const index = Math.trunc(Number(args[1])) || 0;
  if (index < 0) return length + index;
  return Math.min(index, length - 1);
}

function stepsOf(
  method: ScannedArrayMethod,
  length: number,
  args: unknown[],
  found: number
): number {
  if (method === 'splice') return length - forwardStart(length, args[0]);
  if (method === 'lastIndexOf') {
    const start = backwardStart(length, args);
    return found === -1 ? start + 1 : start - found + 1;
  }
  const start = forwardStart(length, args[1]);
  return found === -1 ? length - start : found - start + 1;
}

function countArrayScans(tally: Tally): Restore {
  const originals = SCANNED_ARRAY_METHODS.map((method) => {
    const descriptor = Object.getOwnPropertyDescriptor(
      Array.prototype,
      method
    ) as PropertyDescriptor;
    return { method, descriptor };
  });
  const { indexOf } = Array.prototype;
  for (const { method, descriptor } of originals) {
    const original = descriptor.value as (...args: unknown[]) => unknown;
    Object.defineProperty(Array.prototype, method, {
      ...descriptor,
      value: function (this: unknown[], ...args: unknown[]): unknown {
        if (tally.counting) {
          const { length } = this;
          const found =
            method === 'includes'
              ? (Reflect.apply(indexOf, this, args) as number)
              : -1;
          const result = Reflect.apply(original, this, args);
          const index =
            method === 'indexOf' || method === 'lastIndexOf'
              ? (result as number)
              : found;
          tally.steps += Math.max(stepsOf(method, length, args, index), 0);
          return result;
        }
        return Reflect.apply(original, this, args);
      },
    });
  }
  return () => {
    for (const { method, descriptor } of originals) {
      Object.defineProperty(Array.prototype, method, descriptor);
    }
  };
}

function nodeWithChildrenPrototypes(): Set<object> {
  const prototypes = new Set<object>([NodeWithChildren.prototype]);
  let prototype: object | null = Object.getPrototypeOf(
    cheerio.load('<p></p>')('p').get(0)
  );
  while (prototype != null) {
    if (Object.prototype.hasOwnProperty.call(prototype, 'firstChild'))
      prototypes.add(prototype);
    prototype = Object.getPrototypeOf(prototype);
  }
  return prototypes;
}

function countChildrenReads(tally: Tally): Restore {
  const originals = [...nodeWithChildrenPrototypes()].map((prototype) => ({
    prototype,
    descriptor: Object.getOwnPropertyDescriptor(prototype, 'children'),
  }));
  for (const { prototype } of originals) {
    Object.defineProperty(prototype, 'children', {
      configurable: true,
      set(this: object, value: unknown) {
        let children = value;
        Object.defineProperty(this, 'children', {
          configurable: true,
          enumerable: true,
          get() {
            if (tally.counting) tally.steps += 1;
            return children;
          },
          set(next: unknown) {
            children = next;
          },
        });
      },
    });
  }
  return () => {
    for (const { prototype, descriptor } of originals) {
      if (descriptor == null) {
        Reflect.deleteProperty(prototype, 'children');
      } else {
        Object.defineProperty(prototype, 'children', descriptor);
      }
    }
  };
}

let measuring = false;

function isThenable(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value != null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function countWork(prepare: () => () => void): number {
  if (measuring) {
    throw new Error('countWork cannot measure inside another countWork');
  }
  measuring = true;
  const tally: Tally = { steps: 0, counting: false };
  const restoreChildren = countChildrenReads(tally);
  const restoreScans = countArrayScans(tally);
  try {
    const run = prepare();
    tally.counting = true;
    const result: unknown = run();
    if (isThenable(result)) {
      throw new Error('countWork measures synchronous runs only');
    }
  } finally {
    tally.counting = false;
    restoreScans();
    restoreChildren();
    measuring = false;
  }
  return tally.steps;
}

const REASON = 'unreachable: the route requires a session';

function hiddenSkip(): object {
  return Object.defineProperty({}, 'free', {
    value: 'nope',
    enumerable: false,
  });
}

function getterSkip(): object {
  return Object.defineProperty({}, 'free', {
    get: () => REASON,
    enumerable: true,
  });
}

function proxySkip(): object {
  return new Proxy(
    {},
    {
      ownKeys: () => ['free'],
      getOwnPropertyDescriptor: () => ({
        value: REASON,
        enumerable: true,
        configurable: true,
      }),
      has: () => false,
    }
  );
}

function symbolSkip(): object {
  return { [Symbol('free')]: REASON };
}

function inheritedSkip(): object {
  return Object.create({ free: REASON });
}

export const UNTYPED_SKIPS: ReadonlyArray<readonly [string, () => unknown]> = [
  ['no prefix', () => ({ free: 'the route requires a session' })],
  ['a bare prefix', () => ({ free: 'unreachable: ' })],
  ['a one-word reason', () => ({ free: 'unreachable: auth' })],
  ['a two-word reason', () => ({ free: 'unreachable: needs auth' })],
  ['a non-string reason', () => ({ free: true })],
  [
    'a population not on the list',
    () => ({ 'free-trial': 'unreachable: no such plan exists' }),
  ],
  ['a non-enumerable key', hiddenSkip],
  ['a getter', getterSkip],
  ['a symbol key', symbolSkip],
  ['an inherited key', inheritedSkip],
  ['an array', () => [REASON]],
  ['null', () => null],
  ['a Proxy whose keys disagree with its lookups', proxySkip],
];

export const TYPED_SKIP = {
  'signed-out': REASON,
} as const;

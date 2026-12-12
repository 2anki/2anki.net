import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ARRIVALS,
  UntypedSkipError,
  VISITOR_STATES,
  VISITOR_STATE_BY_POPULATION,
  coveredVisitorStates,
  eachVisitor,
  type PopulationSkips,
  type VisitorPopulation,
} from './visitorStates';

function readServerPopulations(): string[] {
  const source = readFileSync(
    join(__dirname, '../../../src/test/visitorPopulations.ts'),
    'utf8'
  );
  const list = /VISITOR_POPULATIONS = \[([^\]]*)\]/.exec(source);
  return Array.from(list?.[1].matchAll(/'([a-z-]+)'/g) ?? [], (m) => m[1]);
}

describe('web visitor states', () => {
  it('lists the server populations in the same order', () => {
    const serverPopulations = readServerPopulations();
    expect(serverPopulations.length).toBeGreaterThan(0);
    expect(VISITOR_STATES.map((state) => state.population)).toEqual(
      serverPopulations
    );
  });

  it('keys every state by its own population', () => {
    for (const [key, state] of Object.entries(VISITOR_STATE_BY_POPULATION)) {
      expect(state.population).toBe(key);
    }
  });
});

describe('eachVisitor over every population and arrival', () => {
  const seen: string[] = [];

  eachVisitor()(
    'runs the body for %s on %s',
    (_visitor, arrival, _q, state) => {
      seen.push(`${state.population}|${arrival}`);
      expect(VISITOR_STATE_BY_POPULATION[state.population]).toBe(state);
    }
  );

  it('ran the body once per population and arrival', () => {
    expect(seen).toEqual(
      ARRIVALS.flatMap(([arrival]) =>
        VISITOR_STATES.map((state) => `${state.population}|${arrival}`)
      )
    );
  });
});

describe('eachVisitor with a typed skip', () => {
  const seen: VisitorPopulation[] = [];

  eachVisitor({
    'signed-out': 'unreachable: the page requires a session',
  })('runs the body for %s on %s', (_visitor, _arrival, _q, state) => {
    seen.push(state.population);
    expect(state.isLoggedIn).toBe(true);
  });

  it('ran every population but the skipped one', () => {
    expect(new Set(seen)).toEqual(
      new Set(
        VISITOR_STATES.map((state) => state.population).filter(
          (population) => population !== 'signed-out'
        )
      )
    );
  });
});

describe('typed skips', () => {
  it.each([
    ['no prefix', { free: 'the page requires a session' }],
    ['a bare prefix', { free: 'unreachable: ' }],
    ['a one-word reason', { free: 'unreachable: auth' }],
    ['a non-string reason', { free: true }],
    [
      'a population not on the list',
      { 'free-trial': 'unreachable: no such plan exists' },
    ],
    [
      'a non-enumerable key',
      Object.defineProperty({}, 'free', { value: 'nope', enumerable: false }),
    ],
  ])('refuses a skip with %s', (_label, skip) => {
    expect(() =>
      coveredVisitorStates(skip as unknown as PopulationSkips)
    ).toThrow(UntypedSkipError);
  });

  it('refuses skipping every population', () => {
    const skipAll = Object.fromEntries(
      VISITOR_STATES.map((state) => [
        state.population,
        'unreachable: nobody reaches this page',
      ])
    ) as PopulationSkips;
    expect(() => eachVisitor(skipAll)).toThrow(UntypedSkipError);
  });
});

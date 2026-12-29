import { describe, expect, it } from 'vitest';
import { getDatedPassName, getPlanLabel } from './getPlanLabel';

describe('a dated pass bought in the iOS or Mac app', () => {
  it.each([
    ['24h', 'Day Pass'],
    ['7d', 'Week Pass'],
    ['120d', 'Semester Pass'],
  ] as const)('names the %s pass like a web-bought one', (passKind, name) => {
    const appLocals = { subscriber: true, planSource: 'apple', passKind };

    expect(getDatedPassName(appLocals)).toBe(name);
    expect(getPlanLabel(appLocals)).toBe(name);
  });
});

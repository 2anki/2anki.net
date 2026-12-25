import { vi } from 'vitest';
import { assertBootConfig, inspectConfig, CONFIG_VARS } from './config';

const fullEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(CONFIG_VARS.map((v) => [v.name, 'set']));

describe('inspectConfig', () => {
  it('reports nothing missing when every variable is set', () => {
    expect(inspectConfig(fullEnv())).toEqual({
      missingFatal: [],
      missingProductionFatal: [],
      missingWarn: [],
    });
  });

  it('reports unset and empty-string variables as missing', () => {
    const env = fullEnv();
    delete env.SECRET;
    env.STRIPE_KEY = '';

    const report = inspectConfig(env);

    expect(report.missingFatal).toEqual(['SECRET']);
    expect(report.missingProductionFatal).toEqual([]);
    expect(report.missingWarn).toEqual(['STRIPE_KEY']);
  });
});

describe('assertBootConfig', () => {
  it('throws naming every missing fatal variable at once', () => {
    const env = fullEnv();
    delete env.SECRET;
    delete env.WORKSPACE_BASE;

    expect(() => assertBootConfig(env)).toThrow(
      /SECRET.*WORKSPACE_BASE|WORKSPACE_BASE.*SECRET/
    );
  });

  it('boots quietly outside production when warn variables are unset', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = fullEnv();
    delete env.STRIPE_KEY;
    env.NODE_ENV = 'test';

    expect(() => assertBootConfig(env)).not.toThrow();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('prints one block naming unset warn variables in production', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = fullEnv();
    delete env.STRIPE_KEY;
    delete env.ANTHROPIC_API_KEY;
    env.NODE_ENV = 'production';

    expect(() => assertBootConfig(env)).not.toThrow();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const message = errorSpy.mock.calls[0][0] as string;
    expect(message).toContain('STRIPE_KEY');
    expect(message).toContain('ANTHROPIC_API_KEY');
    errorSpy.mockRestore();
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])(
    'refuses to boot in production when THE_HASHING_SECRET is %s',
    (_label, value) => {
      const env = fullEnv();
      env.NODE_ENV = 'production';
      if (value == null) {
        delete env.THE_HASHING_SECRET;
      } else {
        env.THE_HASHING_SECRET = value;
      }

      expect(() => assertBootConfig(env)).toThrow(/THE_HASHING_SECRET/);
    }
  );

  it('boots outside production when THE_HASHING_SECRET is unset', () => {
    const env = fullEnv();
    env.NODE_ENV = 'development';
    delete env.THE_HASHING_SECRET;

    expect(() => assertBootConfig(env)).not.toThrow();
  });

  it('refuses to boot in production naming SECRET and THE_HASHING_SECRET together', () => {
    const env = fullEnv();
    env.NODE_ENV = 'production';
    delete env.SECRET;
    delete env.THE_HASHING_SECRET;

    expect(() => assertBootConfig(env)).toThrow(
      'unset: SECRET, THE_HASHING_SECRET'
    );
  });

  it('keeps every inventoried variable documented in env.example', async () => {
    const fs = await vi.importActual<typeof import('fs')>('fs');
    const example = fs.readFileSync('src/env.example', 'utf8');
    for (const spec of CONFIG_VARS) {
      expect(example).toContain(`${spec.name}=`);
    }
  });
});

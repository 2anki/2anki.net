import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import {
  CARD_MODEL_PROVIDER_IDS,
  type CardModelProviderId,
} from '../../src/lib/claude/providers/CardModelProvider';
import { createRedactor } from './redact';
import { resolveSpendCaps, type SpendCaps } from './spendLedger';

const UNREACHABLE_DATABASE = 'postgres://quality-check.invalid:5432/none';

export interface CliOptions {
  dryRun: boolean;
  fixtureIds?: string[];
  providerIds?: CardModelProviderId[];
  caps: SpendCaps;
  outDir?: string;
}

function list(value: string | undefined): string[] | undefined {
  if (value == null) return undefined;
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function isProviderId(value: string): value is CardModelProviderId {
  return (CARD_MODEL_PROVIDER_IDS as readonly string[]).includes(value);
}

function dollars(value: string | undefined, flag: string): number | undefined {
  if (value == null) return undefined;
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new Error(`${flag} must be a number`);
  return amount;
}

export function parseCliArgs(argv: string[]): CliOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: false },
      fixtures: { type: 'string' },
      providers: { type: 'string' },
      'max-usd-per-provider': { type: 'string' },
      'max-usd-total': { type: 'string' },
      out: { type: 'string' },
    },
    strict: true,
  });
  const providerIds = list(values.providers);
  const unknown = providerIds?.filter((id) => !isProviderId(id)) ?? [];
  if (unknown.length > 0) {
    throw new Error(`Unknown provider: ${unknown.join(', ')}`);
  }
  const requested: Partial<SpendCaps> = {};
  const perProviderUsd = dollars(
    values['max-usd-per-provider'],
    '--max-usd-per-provider'
  );
  const totalUsd = dollars(values['max-usd-total'], '--max-usd-total');
  if (perProviderUsd != null) requested.perProviderUsd = perProviderUsd;
  if (totalUsd != null) requested.totalUsd = totalUsd;
  return {
    dryRun: values['dry-run'] ?? false,
    fixtureIds: list(values.fixtures),
    providerIds: providerIds?.filter(isProviderId),
    caps: resolveSpendCaps(requested),
    outDir: values.out == null ? undefined : path.resolve(values.out),
  };
}

async function main(): Promise<number> {
  const parsed = parseCliArgs(process.argv.slice(2));
  const options = {
    ...parsed,
    outDir:
      parsed.outDir ??
      fs.mkdtempSync(path.join(os.tmpdir(), 'provider-quality-check-')),
  };
  process.env.DATABASE_URL = UNREACHABLE_DATABASE;
  const { runQualityCheck } = await import('./run');
  const { cryptoRandomInt } = await import('./blinding');
  const { createAnthropicJudge, createStubJudge } = await import('./judge');
  const { QUALITY_CHECK_PROVIDERS } = await import('./providers');
  const { createStubCardModelProvider } = await import('./stubProviders');
  const { getAnthropicClient } =
    await import('../../src/lib/claude/ClaudeService');

  const providers = options.dryRun
    ? new Map(
        CARD_MODEL_PROVIDER_IDS.map((id) => [
          id,
          () => createStubCardModelProvider(id),
        ])
      )
    : QUALITY_CHECK_PROVIDERS;
  const outcome = await runQualityCheck(options, {
    env: process.env,
    providers,
    createJudge: options.dryRun
      ? createStubJudge
      : (ledger) => createAnthropicJudge(getAnthropicClient(), ledger),
    random: cryptoRandomInt,
    log: (line) => console.info(line),
    redact: createRedactor(process.env),
  });
  return outcome.exitCode;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : 'Run failed';
      console.error(createRedactor(process.env)(message));
      process.exit(1);
    }
  );
}

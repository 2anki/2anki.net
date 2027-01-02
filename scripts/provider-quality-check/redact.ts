export const PROVIDER_KEY_NAMES = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'MISTRAL_API_KEY',
] as const;

const SHORTEST_SECRET = 8;

export type Redactor = (text: string) => string;

export function createRedactor(env: NodeJS.ProcessEnv): Redactor {
  const secrets = PROVIDER_KEY_NAMES.map((name) => env[name])
    .filter(
      (value): value is string =>
        value != null && value.length >= SHORTEST_SECRET
    )
    .sort((a, b) => b.length - a.length);
  return (text) =>
    secrets.reduce(
      (redacted, secret) => redacted.split(secret).join('[redacted]'),
      text
    );
}

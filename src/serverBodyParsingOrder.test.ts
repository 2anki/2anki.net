import fs from 'node:fs';
import path from 'node:path';

const serverSource = fs.readFileSync(path.join(__dirname, 'server.ts'), 'utf8');

const lineOf = (statement: string): number => {
  const lines = serverSource.split('\n').map((line) => line.trim());
  return lines.indexOf(statement);
};

describe('server.ts body parsing order', () => {
  const jsonParsingLine = lineOf('app.use(defaultJsonBody());');

  it('mounts the default JSON parser', () => {
    expect(jsonParsingLine).toBeGreaterThan(0);
  });

  it.each([
    'app.use(webhookRouter());',
    'app.use(ankifyWebhookRouter());',
    'app.use(sendgridWebhookRouter());',
  ])(
    'mounts %s above all JSON parsing, so its signature check sees the raw body',
    (mount) => {
      const mountLine = lineOf(mount);
      expect(mountLine).toBeGreaterThan(0);
      expect(mountLine).toBeLessThan(jsonParsingLine);
    }
  );

  it('mounts every other router below the JSON parser, so their JSON bodies are parsed', () => {
    const webhookMounts = new Set([
      'app.use(webhookRouter());',
      'app.use(ankifyWebhookRouter());',
      'app.use(sendgridWebhookRouter());',
    ]);
    const routerMountLines = serverSource
      .split('\n')
      .map((line, index) => ({ line: line.trim(), index }))
      .filter(
        ({ line }) =>
          /^app\.use\(\w+Router\(/.test(line) && !webhookMounts.has(line)
      )
      .map(({ index }) => index);
    expect(routerMountLines.length).toBeGreaterThan(30);
    expect(Math.min(...routerMountLines)).toBeGreaterThan(jsonParsingLine);
  });

  it('has no other app-wide body parser that would shadow the route limits', () => {
    expect(serverSource).not.toMatch(
      /express\.(json|raw|text|urlencoded)\(|bodyParser/
    );
  });
});

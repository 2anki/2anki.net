import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import { mountTemplateAssets } from './mountTemplateAssets';

const REAL_TEMPLATE_DIR = path.join(__dirname, '../templates');

async function listen(app: express.Express): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const address = server.address();
      if (address == null || typeof address === 'string') {
        reject(new Error('expected an ephemeral port'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('mountTemplateAssets', () => {
  let templateDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    templateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'templates-'));
    fs.writeFileSync(path.join(templateDir, 'n2a.css'), '.card{}');
    fs.writeFileSync(path.join(templateDir, 'n2a-basic.json'), '{}');
    fs.writeFileSync(path.join(templateDir, 'basic_front.html'), '{{Front}}');
    fs.mkdirSync(path.join(templateDir, 'hljs-themes'));
    fs.writeFileSync(
      path.join(templateDir, 'hljs-themes', 'github.css'),
      '.hljs{}'
    );
    fs.writeFileSync(path.join(templateDir, 'helper.ts'), 'export {};');
    fs.writeFileSync(path.join(templateDir, 'helper.js'), 'exports = {};');
    fs.writeFileSync(path.join(templateDir, 'helper.test.js'), 'test();');
    fs.writeFileSync(path.join(templateDir, 'helper.js.map'), '{}');
    fs.writeFileSync(path.join(templateDir, 'helper.d.ts'), 'export {};');
    fs.writeFileSync(path.join(templateDir, '.env'), 'X=1');

    const app = express();
    mountTemplateAssets(app, templateDir);
    ({ server, baseUrl } = await listen(app));
  });

  afterAll(async () => {
    await closeServer(server);
    fs.rmSync(templateDir, { recursive: true, force: true });
  });

  it.each([
    ['/templates/n2a.css', '.card{}'],
    ['/templates/n2a-basic.json', '{}'],
    ['/templates/basic_front.html', '{{Front}}'],
    ['/templates/hljs-themes/github.css', '.hljs{}'],
  ])('serves the note type asset %s', async (url, body) => {
    const response = await fetch(`${baseUrl}${url}`);

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(body);
  });

  it.each([
    '/templates/helper.ts',
    '/templates/helper.js',
    '/templates/helper.test.js',
    '/templates/helper.js.map',
    '/templates/helper.d.ts',
    '/templates/HELPER.TS',
    '/templates/.env',
  ])('does not serve the server code file %s', async (url) => {
    const response = await fetch(`${baseUrl}${url}`);

    expect(response.status).toBe(404);
  });

  it('leaves the templates gallery page to the app router', async () => {
    const response = await fetch(`${baseUrl}/templates/`);

    expect(response.status).toBe(404);
  });
});

describe('mountTemplateAssets over the shipped templates directory', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    mountTemplateAssets(app, REAL_TEMPLATE_DIR);
    ({ server, baseUrl } = await listen(app));
  });

  afterAll(() => closeServer(server));

  it('serves the Notion note type stylesheet', async () => {
    const response = await fetch(`${baseUrl}/templates/notion.css`);

    expect(response.status).toBe(200);
  });

  it.each(['/templates/helper.ts', '/templates/helper.test.ts'])(
    'does not serve the server source %s',
    async (url) => {
      const response = await fetch(`${baseUrl}${url}`);

      expect(response.status).toBe(404);
    }
  );
});

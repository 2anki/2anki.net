import express from 'express';

import ApkgRouter from './ApkgRouter';
import ImageOcclusionRouter from './ImageOcclusionRouter';
import UploadRouter from './UploadRouter';

interface RouteLayer {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: { name: string }[];
  };
}

function handlerNames(router: express.Router, routePath: string): string[] {
  const layers = router.stack as unknown as RouteLayer[];
  const layer = layers.find(
    (l) => l.route?.path === routePath && l.route.methods.post === true
  );
  return layer?.route?.stack.map((h) => h.name) ?? [];
}

const CLEANUP = 'removeUploadsOnRefusalHandler';

describe('routes that write uploads to disk remove them on a refusal', () => {
  beforeAll(() => {
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['ApkgRouter', '/api/apkg/import'],
    ['ApkgRouter', '/api/apkg/pdf'],
    ['ApkgRouter', '/api/apkg/pdf/preview'],
    ['ApkgRouter', '/api/apkg/csv'],
    ['ImageOcclusionRouter', '/api/image-occlusion'],
    ['ImageOcclusionRouter', '/api/image-occlusion/draft/image'],
  ])('%s %s mounts the cleanup before multer', (routerName, routePath) => {
    const router =
      routerName === 'ApkgRouter' ? ApkgRouter() : ImageOcclusionRouter();
    const names = handlerNames(router, routePath);

    expect(names).toContain(CLEANUP);
    expect(names).toContain('multerMiddleware');
    expect(names.indexOf(CLEANUP)).toBeLessThan(
      names.indexOf('multerMiddleware')
    );
  });

  it.each(['/api/upload/file', '/api/upload/retry-with-credential'])(
    'UploadRouter %s mounts the cleanup before the handler that runs multer',
    (routePath) => {
      const names = handlerNames(UploadRouter(), routePath);

      expect(names).toContain(CLEANUP);
      expect(names.indexOf(CLEANUP)).toBeLessThan(names.length - 1);
    }
  );
});

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDoc } from './loader';
import { SUPPORTED_LANGUAGES } from '../../lib/i18n/supportedLanguages';

const docs = import.meta.glob('./content/**/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const docsWithVideo = Object.entries(docs).filter(([, body]) =>
  body.includes('youtube.com/embed/')
);

const PUBLIC_DIR = resolve(__dirname, '../../../public');

function iframes(body: string): string[] {
  return body.match(/<iframe[\s\S]*?<\/iframe>/g) ?? [];
}

function posterPath(iframe: string): string | undefined {
  return /<img src='([^']+)'/.exec(iframe)?.[1];
}

describe('docs videos', () => {
  it('finds the image occlusion, upload and Claude guides in English and German', () => {
    expect(docsWithVideo.map(([path]) => path).sort()).toEqual([
      './content/cards/image-occlusion.md',
      './content/de/cards/image-occlusion.md',
      './content/de/start-here/upload-a-file.md',
      './content/de/start-here/use-in-claude.md',
      './content/start-here/upload-a-file.md',
      './content/start-here/use-in-claude.md',
    ]);
  });

  it.each(docsWithVideo)(
    '%s loads the YouTube player only when the reader presses play',
    (_path, body) => {
      const frames = iframes(body);
      expect(frames.length).toBeGreaterThan(0);
      for (const frame of frames) {
        expect(frame).not.toMatch(/\ssrc="/);
        expect(frame).toMatch(
          /<a href='https:\/\/www\.youtube\.com\/embed\/[\w-]+\?autoplay=1'>/
        );
      }
    }
  );

  it.each(docsWithVideo)(
    '%s shows a poster served by 2anki.net',
    (_path, body) => {
      for (const frame of iframes(body)) {
        const poster = posterPath(frame);
        expect(poster).toMatch(/^\/docs-assets\/[\w-]+\.jpg$/);
        expect(existsSync(resolve(PUBLIC_DIR, `.${poster}`))).toBe(true);
      }
    }
  );

  it.each(
    SUPPORTED_LANGUAGES.flatMap((language) =>
      ['cards/image-occlusion', 'start-here/upload-a-file'].map(
        (slug) => [language, slug] as const
      )
    )
  )('serves %s readers of %s the poster, not the player', (language, slug) => {
    const body = loadDoc(slug, language)?.body ?? '';
    expect(body).toContain(`<img src='/docs-assets/`);
    expect(body).not.toContain('src="https://www.youtube.com/');
  });

  it.each(docsWithVideo)(
    '%s outlines the poster link for keyboard users',
    (_path, body) => {
      for (const frame of iframes(body)) {
        expect(frame).toMatch(/a:focus-visible\{outline:3px solid #[0-9a-f]+/);
      }
    }
  );
});

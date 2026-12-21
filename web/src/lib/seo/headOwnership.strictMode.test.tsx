import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useCanonicalLink } from './useCanonicalLink';
import { useOgUrlMeta } from './useOgUrlMeta';

function Page({ url }: Readonly<{ url: string }>) {
  useCanonicalLink(url);
  useOgUrlMeta(url);
  return null;
}

const values = (selector: string, attribute: string) =>
  Array.from(document.head.querySelectorAll(selector)).map((el) =>
    el.getAttribute(attribute)
  );

const addPrerendered = (url: string) => {
  const link = document.createElement('link');
  link.setAttribute('rel', 'canonical');
  link.setAttribute('href', url);
  const meta = document.createElement('meta');
  meta.setAttribute('property', 'og:url');
  meta.setAttribute('content', url);
  document.head.append(link, meta);
};

afterEach(() => {
  document.head
    .querySelectorAll('link[rel="canonical"], meta[property="og:url"]')
    .forEach((el) => el.remove());
});

describe('head ownership under StrictMode', () => {
  it('keeps one canonical and one og:url over a prerendered head', () => {
    addPrerendered('https://2anki.net/app/');
    render(
      <StrictMode>
        <Page url="https://2anki.net/app/" />
      </StrictMode>
    );
    expect(values('link[rel="canonical"]', 'href')).toEqual([
      'https://2anki.net/app/',
    ]);
    expect(values('meta[property="og:url"]', 'content')).toEqual([
      'https://2anki.net/app/',
    ]);
  });

  it('removes both tags on unmount', () => {
    addPrerendered('https://2anki.net/app/');
    const { unmount } = render(
      <StrictMode>
        <Page url="https://2anki.net/app/" />
      </StrictMode>
    );
    unmount();
    expect(values('link[rel="canonical"]', 'href')).toEqual([]);
    expect(values('meta[property="og:url"]', 'content')).toEqual([]);
  });
});

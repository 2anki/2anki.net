import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useOgUrlMeta } from './useOgUrlMeta';

function Page({ url }: Readonly<{ url?: string }>) {
  useOgUrlMeta(url);
  return null;
}

const ogUrls = (): Array<string | null> =>
  Array.from(document.head.querySelectorAll('meta[property="og:url"]')).map(
    (meta) => meta.getAttribute('content')
  );

const addStaticOgUrl = (url: string) => {
  const meta = document.createElement('meta');
  meta.setAttribute('property', 'og:url');
  meta.setAttribute('content', url);
  document.head.appendChild(meta);
};

afterEach(() => {
  document.head
    .querySelectorAll('meta[property="og:url"]')
    .forEach((meta) => meta.remove());
});

describe('useOgUrlMeta', () => {
  it('adds og:url when the page has none', () => {
    render(<Page url="https://2anki.net/app/" />);
    expect(ogUrls()).toEqual(['https://2anki.net/app/']);
  });

  it('takes over the prerendered og:url instead of adding a second', () => {
    addStaticOgUrl('https://2anki.net/app/');
    render(<Page url="https://2anki.net/app/" />);
    expect(ogUrls()).toEqual(['https://2anki.net/app/']);
  });

  it('replaces the shell og:url and any stale copy with the page URL', () => {
    addStaticOgUrl('https://2anki.net');
    addStaticOgUrl('https://2anki.net/notion-to-anki/');
    render(<Page url="https://2anki.net/convert/" />);
    expect(ogUrls()).toEqual(['https://2anki.net/convert/']);
  });

  it('follows a navigation to another page', () => {
    const { rerender } = render(<Page url="https://2anki.net/convert/" />);
    rerender(<Page url="https://2anki.net/answers/pdf-to-anki/" />);
    expect(ogUrls()).toEqual(['https://2anki.net/answers/pdf-to-anki/']);
  });

  it('removes og:url when the page goes away', () => {
    const { unmount } = render(<Page url="https://2anki.net/app/" />);
    unmount();
    expect(ogUrls()).toEqual([]);
  });

  it('leaves the head alone when there is no URL to set', () => {
    addStaticOgUrl('https://2anki.net');
    render(<Page />);
    expect(ogUrls()).toEqual(['https://2anki.net']);
  });
});

import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  useCanonicalLink,
  useReleasePrerenderedCanonical,
} from './useCanonicalLink';

function Page({ href }: Readonly<{ href?: string }>) {
  useCanonicalLink(href);
  return null;
}

const canonicalHrefs = (): Array<string | null> =>
  Array.from(document.head.querySelectorAll('link[rel="canonical"]')).map(
    (link) => link.getAttribute('href')
  );

const addStaticCanonical = (href: string) => {
  const link = document.createElement('link');
  link.setAttribute('rel', 'canonical');
  link.setAttribute('href', href);
  document.head.appendChild(link);
};

afterEach(() => {
  document.head
    .querySelectorAll('link[rel="canonical"]')
    .forEach((link) => link.remove());
});

describe('useCanonicalLink', () => {
  it('adds the canonical when the page has none', () => {
    render(<Page href="https://2anki.net/documentation/" />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/documentation/']);
  });

  it('takes over the prerendered canonical instead of adding a second', () => {
    addStaticCanonical('https://2anki.net/documentation/cards/mcq/');
    render(<Page href="https://2anki.net/documentation/cards/mcq/" />);
    expect(canonicalHrefs()).toEqual([
      'https://2anki.net/documentation/cards/mcq/',
    ]);
  });

  it('follows a navigation to another page', () => {
    addStaticCanonical('https://2anki.net/documentation/cards/mcq/');
    const { rerender } = render(
      <Page href="https://2anki.net/documentation/cards/mcq/" />
    );
    rerender(<Page href="https://2anki.net/documentation/cards/html/" />);
    expect(canonicalHrefs()).toEqual([
      'https://2anki.net/documentation/cards/html/',
    ]);
  });

  it('removes the canonical when the page goes away', () => {
    const { unmount } = render(
      <Page href="https://2anki.net/documentation/" />
    );
    unmount();
    expect(canonicalHrefs()).toEqual([]);
  });

  it('leaves the head alone when there is no canonical to set', () => {
    render(<Page />);
    expect(canonicalHrefs()).toEqual([]);
  });

  it('keeps the first of several existing canonicals and removes the rest', () => {
    addStaticCanonical('https://2anki.net/pricing/');
    addStaticCanonical('https://2anki.net/convert/');
    addStaticCanonical('https://2anki.net/about/');
    const first = document.head.querySelector('link[rel="canonical"]');

    render(<Page href="https://2anki.net/upload/" />);

    expect(canonicalHrefs()).toEqual(['https://2anki.net/upload/']);
    expect(document.head.querySelector('link[rel="canonical"]')).toBe(first);
  });

  it('removes only its own canonical when the page goes away', () => {
    const { unmount } = render(<Page href="https://2anki.net/upload/" />);
    addStaticCanonical('https://2anki.net/convert/');

    unmount();

    expect(canonicalHrefs()).toEqual(['https://2anki.net/convert/']);
  });
});

function Release({ pathname }: Readonly<{ pathname: string }>) {
  useReleasePrerenderedCanonical(pathname);
  return null;
}

function Shell({
  pathname,
  href,
}: Readonly<{ pathname: string; href?: string }>) {
  return (
    <>
      <Release pathname={pathname} />
      <Page key={href} href={href} />
    </>
  );
}

describe('useReleasePrerenderedCanonical', () => {
  it('keeps the prerendered canonical while the first page is still loading', () => {
    addStaticCanonical('https://2anki.net/pricing/');
    render(<Shell pathname="/pricing" />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/pricing/']);
  });

  it('drops a prerendered canonical no page took over once the path changes', () => {
    addStaticCanonical('https://2anki.net/pricing/');
    const { rerender } = render(<Shell pathname="/pricing" />);

    rerender(<Shell pathname="/convert" />);

    expect(canonicalHrefs()).toEqual([]);
  });

  it('keeps the prerendered canonical a page took over when only the path changes', () => {
    addStaticCanonical('https://2anki.net/app/');
    const { rerender } = render(
      <Shell pathname="/app" href="https://2anki.net/app/" />
    );

    rerender(<Shell pathname="/app/" href="https://2anki.net/app/" />);

    expect(canonicalHrefs()).toEqual(['https://2anki.net/app/']);
  });

  it('passes a taken-over canonical to the next page on a path change', () => {
    addStaticCanonical('https://2anki.net/');
    const { rerender } = render(
      <Shell pathname="/" href="https://2anki.net/" />
    );

    rerender(<Shell pathname="/upload/" href="https://2anki.net/upload/" />);

    expect(canonicalHrefs()).toEqual(['https://2anki.net/upload/']);
  });

  it('hands a page arriving after the release exactly one canonical', () => {
    addStaticCanonical('https://2anki.net/pricing/');
    const { rerender } = render(<Shell pathname="/pricing" />);

    rerender(<Shell pathname="/about" href="https://2anki.net/about/" />);

    expect(canonicalHrefs()).toEqual(['https://2anki.net/about/']);
  });

  it('leaves canonicals added after the first render alone', () => {
    const { rerender } = render(<Shell pathname="/convert" />);
    addStaticCanonical('https://2anki.net/convert/');

    rerender(<Shell pathname="/notion-marketplace" />);

    expect(canonicalHrefs()).toEqual(['https://2anki.net/convert/']);
  });
});

function StrictShell(props: Readonly<{ pathname: string; href?: string }>) {
  return (
    <StrictMode>
      <Shell {...props} />
    </StrictMode>
  );
}

describe('under StrictMode, as production renders the app', () => {
  it('leaves one canonical on a prerendered page', () => {
    addStaticCanonical('https://2anki.net/app/');
    render(<StrictShell pathname="/app" href="https://2anki.net/app/" />);
    expect(canonicalHrefs()).toEqual(['https://2anki.net/app/']);
  });

  it('keeps the owned canonical when only the path changes', () => {
    addStaticCanonical('https://2anki.net/app/');
    const { rerender } = render(
      <StrictShell pathname="/app" href="https://2anki.net/app/" />
    );

    rerender(<StrictShell pathname="/app/" href="https://2anki.net/app/" />);

    expect(canonicalHrefs()).toEqual(['https://2anki.net/app/']);
  });

  it('removes the canonical when the page goes away', () => {
    addStaticCanonical('https://2anki.net/app/');
    const { unmount } = render(
      <StrictShell pathname="/app" href="https://2anki.net/app/" />
    );

    unmount();

    expect(canonicalHrefs()).toEqual([]);
  });
});

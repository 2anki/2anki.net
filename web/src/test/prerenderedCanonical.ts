import { afterEach, beforeEach } from 'vitest';

export function canonicalHrefs(): (string | null)[] {
  return Array.from(
    document.head.querySelectorAll('link[rel="canonical"]'),
    (link) => link.getAttribute('href')
  );
}

export function withPrerenderedCanonical(href: string): void {
  let prerendered: HTMLLinkElement | undefined;

  beforeEach(() => {
    prerendered = document.createElement('link');
    prerendered.setAttribute('rel', 'canonical');
    prerendered.setAttribute('href', href);
    document.head.appendChild(prerendered);
  });

  afterEach(() => {
    prerendered?.remove();
  });
}

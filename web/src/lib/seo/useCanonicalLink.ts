import { useEffect, useState } from 'react';

const CANONICAL_SELECTOR = 'link[rel="canonical"]';

const ownedCanonicals = new WeakSet<HTMLLinkElement>();

function canonicalLinks(): HTMLLinkElement[] {
  return Array.from(
    document.head.querySelectorAll<HTMLLinkElement>(CANONICAL_SELECTOR)
  );
}

// A prerendered page ships its canonical in the HTML. A lazily loaded page that
// renders one through Helmet gets a second tag beside it, because React only
// adopts existing head tags outside a suspended subtree. Owning the one tag
// here keeps exactly one canonical, on a direct load and after navigation.
export function useCanonicalLink(href: string | undefined): void {
  useEffect(() => {
    if (href == null) {
      return undefined;
    }
    const [existing, ...stale] = canonicalLinks();
    for (const link of stale) {
      link.remove();
    }
    const link = existing ?? document.createElement('link');
    link.setAttribute('rel', 'canonical');
    link.setAttribute('href', href);
    if (existing == null) {
      document.head.appendChild(link);
    }
    ownedCanonicals.add(link);
    return () => {
      ownedCanonicals.delete(link);
      link.remove();
    };
  }, [href]);
}

export function useReleasePrerenderedCanonical(pathname: string): void {
  const [prerendered] = useState(() => ({
    pathname,
    links: canonicalLinks(),
  }));

  useEffect(() => {
    if (pathname === prerendered.pathname) {
      return;
    }
    for (const link of prerendered.links) {
      if (!ownedCanonicals.has(link)) {
        link.remove();
      }
    }
  }, [pathname, prerendered]);
}

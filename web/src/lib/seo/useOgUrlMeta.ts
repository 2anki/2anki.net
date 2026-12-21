import { useEffect } from 'react';

const OG_URL_SELECTOR = 'meta[property="og:url"]';

export function useOgUrlMeta(url: string | undefined): void {
  useEffect(() => {
    if (url == null) {
      return undefined;
    }
    const [existing, ...stale] = Array.from(
      document.head.querySelectorAll<HTMLMetaElement>(OG_URL_SELECTOR)
    );
    for (const meta of stale) {
      meta.remove();
    }
    const meta = existing ?? document.createElement('meta');
    meta.setAttribute('property', 'og:url');
    meta.setAttribute('content', url);
    if (existing == null) {
      document.head.appendChild(meta);
    }
    return () => meta.remove();
  }, [url]);
}

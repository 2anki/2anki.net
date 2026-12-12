const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function localBaseUrl(candidate) {
  const url = new URL(candidate);
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(`VERIFY_BASE_URL must be http on localhost or 127.0.0.1, got ${candidate}`);
  }
  return url.origin;
}

export function appRouteUrl(route, baseUrl, usage) {
  if (typeof route !== 'string' || !route.startsWith('/')) {
    throw new Error(usage);
  }
  const base = new URL(baseUrl);
  const target = new URL(route, base);
  if (target.origin !== base.origin) {
    throw new Error(`${usage}; ${JSON.stringify(route)} resolves to ${target.origin}`);
  }
  return target.href;
}

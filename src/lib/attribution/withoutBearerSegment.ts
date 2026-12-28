const BEARER_ROUTE_PREFIXES = ['/s/', '/users/r/'];

export function withoutBearerSegment(path: string): string {
  const lowered = path.toLowerCase().replace(/\/{2,}/g, '/');
  const bearerPrefix = BEARER_ROUTE_PREFIXES.find((prefix) =>
    lowered.startsWith(prefix)
  );
  return bearerPrefix ?? path;
}

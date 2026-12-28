const BEARER_ROUTE_PREFIXES = ['/s/', '/users/r/'];
const ENCODED_SLASH = /%(?:25)*2f/gi;
const REPEATED_SLASHES = /\/{2,}/g;

function routeShape(path: string): string {
  return path
    .replace(ENCODED_SLASH, '/')
    .replace(REPEATED_SLASHES, '/')
    .toLowerCase();
}

export function withoutBearerSegment(path: string): string {
  const shape = routeShape(path);
  const bearerPrefix = BEARER_ROUTE_PREFIXES.find((prefix) =>
    shape.startsWith(prefix)
  );
  return bearerPrefix ?? path;
}

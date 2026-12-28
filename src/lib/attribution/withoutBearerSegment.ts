const BEARER_ROUTE_PREFIXES = ['/s/', '/users/r/'];
const ENCODED_SLASH = /%(?:25)*2f/gi;
const BACKSLASHES = /\\/g;
const REPEATED_SLASHES = /\/{2,}/g;
const MAX_DECODE_PASSES = 5;

function decodedFully(path: string): string {
  let current = path;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      return current;
    }
    if (next === current) {
      return current;
    }
    current = next;
  }
  return current;
}

function routeShape(path: string): string {
  return decodedFully(path.replace(ENCODED_SLASH, '/'))
    .replace(BACKSLASHES, '/')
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

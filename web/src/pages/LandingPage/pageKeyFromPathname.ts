export function pageKeyFromPathname(pathname: string): string {
  return pathname.replace(/^\//, '').replace(/\//g, '-');
}

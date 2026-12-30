const BYTES_PER_MEGABYTE = 1024 * 1024;

export function formatMegabytes(bytes: number, language: string): string {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(
    Math.round((bytes / BYTES_PER_MEGABYTE) * 10) / 10
  );
}

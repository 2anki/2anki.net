import path from 'node:path';

const LONGEST_KEPT_EXTENSION = 16;

export function truncateToCodePoints(value: string, maxCodePoints: number) {
  const codePoints = Array.from(value);
  if (codePoints.length <= maxCodePoints) {
    return value;
  }
  return codePoints.slice(0, maxCodePoints).join('');
}

export function truncateFileNameToCodePoints(
  name: string,
  maxCodePoints: number
) {
  const codePoints = Array.from(name);
  if (codePoints.length <= maxCodePoints) {
    return name;
  }
  const extension = Array.from(path.extname(name));
  if (extension.length > LONGEST_KEPT_EXTENSION) {
    return codePoints.slice(0, maxCodePoints).join('');
  }
  const stem = codePoints.slice(0, codePoints.length - extension.length);
  return (
    stem.slice(0, maxCodePoints - extension.length).join('') +
    extension.join('')
  );
}

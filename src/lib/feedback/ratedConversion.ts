import { KNOWN_INPUT_FORMATS } from '../analytics/uploadInputFormat';

export type ConversionOutcome = 'success' | 'failure';

const CONVERSION_OUTCOMES: ReadonlySet<string> = new Set<ConversionOutcome>([
  'success',
  'failure',
]);

// What the rated deck was made from: a file extension or a source kind, never
// a filename. Anything outside the list is stored as null.
const FILE_FORMATS: ReadonlySet<string> = new Set([
  ...KNOWN_INPUT_FORMATS,
  'notion',
  'photo',
]);

export const parseFeedbackFileFormat = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return FILE_FORMATS.has(normalized) ? normalized : null;
};

const isConversionOutcome = (value: unknown): value is ConversionOutcome =>
  typeof value === 'string' && CONVERSION_OUTCOMES.has(value);

export const parseConversionOutcome = (
  value: unknown
): ConversionOutcome | null => (isConversionOutcome(value) ? value : null);

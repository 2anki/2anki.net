export const PHOTO_OPTION_IDS = [
  'sentence',
  'vocabulary',
  'sentence_and_vocabulary',
  'terms',
  'key_facts',
  'questions',
  'diagram',
] as const;

export type PhotoOptionId = (typeof PHOTO_OPTION_IDS)[number];
export type PhotoOptionRoute = 'deck' | 'image-occlusion';
export type PhotoSelectionMode = 'single' | 'multiple';

export interface PhotoSampleCard {
  front: string;
  back: string;
}

export interface PhotoChoiceOption {
  id: PhotoOptionId;
  title: string;
  description: string;
  estimatedCards: number;
  sampleCard: PhotoSampleCard | null;
  route: PhotoOptionRoute;
}

export interface PhotoNeedsChoice {
  status: 'needs_choice';
  seen: string;
  extractedText: string;
  nothingToStudy: boolean;
  suggestedOptionId: PhotoOptionId | null;
  options: PhotoChoiceOption[];
}

const ALTERNATIVE_IDS: ReadonlySet<PhotoOptionId> = new Set([
  'sentence',
  'vocabulary',
  'sentence_and_vocabulary',
]);

function isOptionId(value: unknown): value is PhotoOptionId {
  return (
    typeof value === 'string' &&
    (PHOTO_OPTION_IDS as readonly string[]).includes(value)
  );
}

function isRoute(value: unknown): value is PhotoOptionRoute {
  return value === 'deck' || value === 'image-occlusion';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function parseSampleCard(value: unknown): PhotoSampleCard | null {
  const card = asRecord(value);
  if (card == null) return null;
  if (typeof card.front !== 'string' || typeof card.back !== 'string') {
    return null;
  }
  return { front: card.front, back: card.back };
}

function parseOption(value: unknown): PhotoChoiceOption | null {
  const raw = asRecord(value);
  if (raw == null) return null;
  if (!isOptionId(raw.id) || !isRoute(raw.route)) return null;
  if (typeof raw.title !== 'string' || typeof raw.description !== 'string') {
    return null;
  }
  const estimate = Number(raw.estimatedCards);
  return {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    estimatedCards: Number.isFinite(estimate)
      ? Math.max(0, Math.round(estimate))
      : 0,
    sampleCard: parseSampleCard(raw.sampleCard),
    route: raw.route,
  };
}

export function parseNeedsChoice(body: unknown): PhotoNeedsChoice | null {
  const raw = asRecord(body);
  if (raw?.status !== 'needs_choice') return null;
  const rawOptions = Array.isArray(raw.options) ? raw.options : [];
  const options = rawOptions
    .map(parseOption)
    .filter((o): o is PhotoChoiceOption => o != null);
  return {
    status: 'needs_choice',
    seen: stringOr(raw.seen, ''),
    extractedText: stringOr(raw.extractedText, ''),
    nothingToStudy: raw.nothingToStudy === true || options.length === 0,
    suggestedOptionId: isOptionId(raw.suggestedOptionId)
      ? raw.suggestedOptionId
      : null,
    options,
  };
}

export function deckOptions(options: PhotoChoiceOption[]): PhotoChoiceOption[] {
  return options.filter((o) => o.route === 'deck');
}

export function selectionModeFor(ids: PhotoOptionId[]): PhotoSelectionMode {
  return ids.some((id) => ALTERNATIVE_IDS.has(id)) ? 'single' : 'multiple';
}

export function initialSelection(
  options: PhotoChoiceOption[],
  suggestedOptionId: PhotoOptionId | null
): PhotoOptionId[] {
  const buildable = deckOptions(options);
  if (buildable.length === 0) return [];
  const ids = buildable.map((o) => o.id);
  if (selectionModeFor(ids) === 'multiple') return ids;
  const suggested = buildable.find((o) => o.id === suggestedOptionId);
  return [(suggested ?? buildable[0]).id];
}

export function selectedCardCount(
  options: PhotoChoiceOption[],
  selected: PhotoOptionId[]
): number {
  return options
    .filter((o) => selected.includes(o.id))
    .reduce((sum, o) => sum + o.estimatedCards, 0);
}

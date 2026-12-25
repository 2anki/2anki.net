const CLOZE_CANDIDATE_REGEX = /\{\{c(\d+)::([^}]*)(\}\}?)?/g;
const CLOZE_CLOSE = '}}';
const HINT_SEPARATOR = '::';

export type ClozeSide = 'front' | 'back';

export interface ClozeMarker {
  readonly index: number;
  readonly length: number;
  readonly number: number;
  readonly answer: string;
  readonly hint: string | undefined;
}

export function findClozeMarkers(value: string): ClozeMarker[] {
  const markers: ClozeMarker[] = [];
  for (const match of value.matchAll(CLOZE_CANDIDATE_REGEX)) {
    if (match[3] === CLOZE_CLOSE) {
      const body = match[2];
      const separatorAt = body.indexOf(HINT_SEPARATOR);
      markers.push({
        index: match.index,
        length: match[0].length,
        number: Number.parseInt(match[1], 10),
        answer: separatorAt === -1 ? body : body.slice(0, separatorAt),
        hint:
          separatorAt === -1
            ? undefined
            : body.slice(separatorAt + HINT_SEPARATOR.length),
      });
    }
  }
  return markers;
}

export function hasClozeMarkers(value: string): boolean {
  return findClozeMarkers(value).length > 0;
}

function renderMarker(
  marker: ClozeMarker,
  activeNumber: number,
  side: ClozeSide
): string {
  if (marker.number !== activeNumber) {
    return marker.answer;
  }
  if (side === 'front') {
    const placeholder =
      marker.hint && marker.hint.length > 0 ? marker.hint : '…';
    return `<span class="cloze">[${placeholder}]</span>`;
  }
  return `<span class="cloze">${marker.answer}</span>`;
}

export function applyCloze(
  value: string,
  activeNumber: number,
  side: ClozeSide
): string {
  let rendered = '';
  let consumed = 0;
  for (const marker of findClozeMarkers(value)) {
    rendered += value.slice(consumed, marker.index);
    rendered += renderMarker(marker, activeNumber, side);
    consumed = marker.index + marker.length;
  }
  return rendered + value.slice(consumed);
}

export function applyClozeToFields(
  fields: string[],
  activeNumber: number,
  side: ClozeSide
): string[] {
  return fields.map((value) => applyCloze(value, activeNumber, side));
}

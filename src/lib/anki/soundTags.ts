const SOUND_TAG_OPENING = '[sound:';
const SOUND_TAG_CLOSING = ']';

export interface SoundTag {
  readonly start: number;
  readonly end: number;
  readonly filename: string;
}

export function findSoundTags(html: string): SoundTag[] {
  const tags: SoundTag[] = [];
  let start = html.indexOf(SOUND_TAG_OPENING);
  while (start !== -1) {
    const nameStart = start + SOUND_TAG_OPENING.length;
    const close = html.indexOf(SOUND_TAG_CLOSING, nameStart);
    if (close === -1) {
      break;
    }
    if (close === nameStart) {
      start = html.indexOf(SOUND_TAG_OPENING, start + 1);
    } else {
      tags.push({
        start,
        end: close + 1,
        filename: html.slice(nameStart, close),
      });
      start = html.indexOf(SOUND_TAG_OPENING, close + 1);
    }
  }
  return tags;
}

export function replaceSoundTags(
  html: string,
  renderTag: (filename: string, index: number) => string
): string {
  let kept = '';
  let consumed = 0;
  findSoundTags(html).forEach((tag, index) => {
    kept += html.slice(consumed, tag.start) + renderTag(tag.filename, index);
    consumed = tag.end;
  });
  return kept + html.slice(consumed);
}

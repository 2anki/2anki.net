import { findImgTag } from '../../lib/anki/imgTags';
import { ownValue } from '../../lib/misc/ownValue';
import { findSoundTags, replaceSoundTags } from '../../lib/anki/soundTags';

type MediaFetcher = (filename: string) => Promise<string | false>;

const MAX_INLINE_MEDIA_FILES = 200;
const MAX_DECODED_BYTES = 5 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
};

const IMAGE_MISSING_CHIP =
  '<span class="n2a-review-missing">Image not in Anki</span>';
const AUDIO_MISSING_CHIP =
  '<span class="n2a-review-missing">Audio not in Anki</span>';

const isBareFilename = (src: string): boolean =>
  !/^(?:https?:|data:|\/)/i.test(src);

const mimeFor = (filename: string): string | null => {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) {
    return null;
  }
  const ext = filename.slice(dot + 1).toLowerCase();
  return ownValue(MIME_BY_EXTENSION, ext) ?? null;
};

const isOversized = (base64: string): boolean =>
  base64.length * 0.75 > MAX_DECODED_BYTES;

const resolveDataUri = async (
  filename: string,
  fetchMedia: MediaFetcher,
  cache: Map<string, string | null>
): Promise<string | null> => {
  if (cache.has(filename)) {
    return cache.get(filename) ?? null;
  }

  const mime = mimeFor(filename);
  if (mime == null) {
    cache.set(filename, null);
    return null;
  }

  if (cache.size >= MAX_INLINE_MEDIA_FILES) {
    return null;
  }

  const fetched = await fetchMedia(filename);
  if (fetched === false || fetched == null || isOversized(fetched)) {
    cache.set(filename, null);
    return null;
  }

  const dataUri = `data:${mime};base64,${fetched}`;
  cache.set(filename, dataUri);
  return dataUri;
};

const replaceImages = async (
  html: string,
  fetchMedia: MediaFetcher,
  cache: Map<string, string | null>
): Promise<string> => {
  let kept = '';
  let consumed = 0;

  for (
    let imgTag = findImgTag(html, 0);
    imgTag !== null;
    imgTag = findImgTag(html, imgTag.end)
  ) {
    const tag = html.slice(imgTag.start, imgTag.end);
    const srcMatch = /\bsrc\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (srcMatch == null || !isBareFilename(srcMatch[1])) {
      continue;
    }

    const dataUri = await resolveDataUri(srcMatch[1], fetchMedia, cache);
    const rendered =
      dataUri == null
        ? IMAGE_MISSING_CHIP
        : tag.slice(0, srcMatch.index) +
          `src="${dataUri}"` +
          tag.slice(srcMatch.index + srcMatch[0].length);
    kept += html.slice(consumed, imgTag.start) + rendered;
    consumed = imgTag.end;
  }

  return kept + html.slice(consumed);
};

const replaceSounds = async (
  html: string,
  fetchMedia: MediaFetcher,
  cache: Map<string, string | null>
): Promise<string> => {
  const rendered: string[] = [];
  for (const tag of findSoundTags(html)) {
    const dataUri = await resolveDataUri(tag.filename, fetchMedia, cache);
    rendered.push(
      dataUri == null
        ? AUDIO_MISSING_CHIP
        : `<audio controls preload="none" src="${dataUri}"></audio>`
    );
  }

  return replaceSoundTags(html, (_filename, index) => rendered[index]);
};

const replacePlayDirectives = async (
  html: string,
  fetchMedia: MediaFetcher,
  cache: Map<string, string | null>,
  noteSounds: string[]
): Promise<string> => {
  const refs = [...html.matchAll(/\[anki:play:[qa]:(\d+)\]/g)];
  let result = html;

  for (const match of refs) {
    const token = match[0];
    const index = Number(match[1]);
    const filename = noteSounds[index];
    if (filename == null) {
      result = result.replace(token, '');
      continue;
    }

    const dataUri = await resolveDataUri(filename, fetchMedia, cache);
    if (dataUri == null) {
      result = result.replace(token, '');
      continue;
    }

    result = result.replace(
      token,
      `<audio controls preload="none" src="${dataUri}"></audio>`
    );
  }

  return result;
};

export async function inlineReviewMedia(
  html: string,
  fetchMedia: MediaFetcher,
  cache: Map<string, string | null>,
  noteSounds?: string[]
): Promise<string> {
  const withImages = await replaceImages(html, fetchMedia, cache);
  const withAudio = await replaceSounds(withImages, fetchMedia, cache);
  const withPlay = await replacePlayDirectives(
    withAudio,
    fetchMedia,
    cache,
    noteSounds ?? []
  );
  return withPlay.replace(/\[anki:play:[qa]:\d+\]/g, '');
}

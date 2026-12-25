import { findSoundTags, replaceSoundTags } from './soundTags';

const OLD_SOUND_TAG_REGEX = /\[sound:([^\]]+)\]/g;

describe('findSoundTags', () => {
  it.each([
    'Q [sound:a.mp3] [sound:b.mp3]',
    'Q [sound:] tail',
    'Q [sound:[sound:a.mp3]',
    'Q [sound:a.mp3',
    '[sound:]]x[sound:a]]',
    '[sound:\na b\n]',
    '[sound:[sound:][sound:c]',
    '',
  ])('finds the tags the regex matched in %j', (html) => {
    const expected = [...html.matchAll(OLD_SOUND_TAG_REGEX)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      filename: match[1],
    }));

    expect(findSoundTags(html)).toEqual(expected);
  });

  it('scans a field of unclosed sound tags in linear time', () => {
    const hostileField = '[sound:'.repeat(200_000);

    const started = performance.now();
    const tags = findSoundTags(hostileField);
    const elapsedMs = performance.now() - started;

    expect(tags).toEqual([]);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});

describe('replaceSoundTags', () => {
  it('renders each tag with its filename and position', () => {
    const out = replaceSoundTags(
      'a [sound:x.mp3] b [sound:] c [sound:y.mp3]',
      (filename, index) => `<${index}:${filename}>`
    );

    expect(out).toBe('a <0:x.mp3> b [sound:] c <1:y.mp3>');
  });

  it('does not expand replacement patterns in the rendered text', () => {
    const out = replaceSoundTags('[sound:x.mp3]', () => '$& $$');

    expect(out).toBe('$& $$');
  });
});

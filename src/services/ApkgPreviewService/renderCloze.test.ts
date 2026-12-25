import { applyCloze, hasClozeMarkers } from './renderCloze';

describe('applyCloze', () => {
  it('blanks the active cloze with … on the front', () => {
    const out = applyCloze('{{c1::Paris}} is the capital', 1, 'front');
    expect(out).toBe('<span class="cloze">[…]</span> is the capital');
  });

  it('uses the hint on the front when provided', () => {
    const out = applyCloze('{{c1::Paris::city}} is the capital', 1, 'front');
    expect(out).toBe('<span class="cloze">[city]</span> is the capital');
  });

  it('reveals the active cloze on the back', () => {
    const out = applyCloze('{{c1::Paris}} is the capital', 1, 'back');
    expect(out).toBe('<span class="cloze">Paris</span> is the capital');
  });

  it('reveals non-active clozes as plain answers on both sides', () => {
    const src = '{{c1::Paris}} — {{c2::France}}';
    expect(applyCloze(src, 1, 'front')).toBe(
      '<span class="cloze">[…]</span> — France'
    );
    expect(applyCloze(src, 2, 'back')).toBe(
      'Paris — <span class="cloze">France</span>'
    );
  });

  it('hasClozeMarkers detects cloze syntax', () => {
    expect(hasClozeMarkers('nothing')).toBe(false);
    expect(hasClozeMarkers('{{c1::x}}')).toBe(true);
  });

  it('does not touch content without cloze markers', () => {
    expect(applyCloze('just text', 1, 'front')).toBe('just text');
  });
});

describe('applyCloze on unusual markers', () => {
  it.each([
    [
      '{{c1::a::}} x',
      '<span class="cloze">[…]</span> x',
      '<span class="cloze">a</span> x',
      'a x',
    ],
    [
      '{{c1::a:::b}} y',
      '<span class="cloze">[:b]</span> y',
      '<span class="cloze">a</span> y',
      'a y',
    ],
    [
      '{{c1::a}b}} {{c2::c}}',
      '{{c1::a}b}} c',
      '{{c1::a}b}} c',
      '{{c1::a}b}} <span class="cloze">[…]</span>',
    ],
    [
      '{{c1::a{{c2::b}}',
      '<span class="cloze">[b]</span>',
      '<span class="cloze">a{{c2</span>',
      'a{{c2',
    ],
    [
      '{{c1::::h}}',
      '<span class="cloze">[h]</span>',
      '<span class="cloze"></span>',
      '',
    ],
    ['{{c12::a::b::c}}}', 'a}', 'a}', 'a}'],
    ['{{c1::a}', '{{c1::a}', '{{c1::a}', '{{c1::a}'],
    [
      'pre {{c1::x}} {{c3::y::z}} {{c2::}}',
      'pre <span class="cloze">[…]</span> y ',
      'pre <span class="cloze">x</span> y ',
      'pre x y <span class="cloze">[…]</span>',
    ],
  ])('renders %s', (source, activeFront, activeBack, otherFront) => {
    expect(applyCloze(source, 1, 'front')).toBe(activeFront);
    expect(applyCloze(source, 1, 'back')).toBe(activeBack);
    expect(applyCloze(source, 2, 'front')).toBe(otherFront);
  });

  it.each([
    ['{{c1::a}', false],
    ['{{C1::a}}', false],
    ['{{c1::a}b}} {{c2::c}}', true],
    ['{{c1::a{{c2::b}}', true],
  ])('hasClozeMarkers(%s) is %s', (source, expected) => {
    expect(hasClozeMarkers(source)).toBe(expected);
  });
});

describe('applyCloze on a field built to stall a backtracking regex', () => {
  const GENEROUS_BOUND_MS = 1_000;
  const hostileField = '{{c1::'.repeat(850) + '::'.repeat(2_500);

  it('renders unclosed markers unchanged in linear time', () => {
    const started = performance.now();
    const front = applyCloze(hostileField, 1, 'front');
    const hasMarkers = hasClozeMarkers(hostileField);
    const elapsedMs = performance.now() - started;

    expect(front).toBe(hostileField);
    expect(hasMarkers).toBe(false);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  });
});

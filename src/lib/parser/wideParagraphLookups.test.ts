import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import {
  induceCardsFromDom,
  sliceElementHtml,
} from './induction/induceCardsFromDom';
import {
  forceWordLayout,
  pairWordQuestionParagraphs,
} from '../../infrastracture/adapters/fileConversion/pairWordQuestionParagraphs';

beforeEach(() => setupTests());

const SMALL = 10_000;
const LARGE = 40_000;
const MAX_RATIO = 6;
const TOGGLE_SMALL = 5_000;
const TOGGLE_LARGE = 40_000;
const TOGGLE_MAX_RATIO = 18;

function runPairs(pairs: number): string {
  return Array.from(
    { length: pairs },
    (_unused, index) => `<strong>b${index}</strong><em>i${index}</em>`
  ).join('');
}

const RUNS_PER_SAMPLE = 4;
const SAMPLES = 3;

function timeRuns(run: () => void, repeats: number): number {
  const started = performance.now();
  for (let repeat = 0; repeat < repeats; repeat += 1) {
    run();
  }
  return performance.now() - started;
}

function growthBetween(
  smallPairs: number,
  largePairs: number,
  prepare: (pairs: number) => () => void,
  repeats: number
): number {
  const small = prepare(smallPairs);
  const large = prepare(largePairs);
  let fastestSmall = Number.POSITIVE_INFINITY;
  let fastestLarge = Number.POSITIVE_INFINITY;
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    fastestSmall = Math.min(fastestSmall, timeRuns(small, repeats));
    fastestLarge = Math.min(fastestLarge, timeRuns(large, repeats));
  }
  return fastestLarge / fastestSmall;
}

function growth(
  prepare: (pairs: number) => () => void,
  repeats: number = RUNS_PER_SAMPLE
): number {
  return growthBetween(SMALL, LARGE, prepare, repeats);
}

function lineBreakQuestions(pairs: number): string {
  return `<p>Which organelle makes energy?<br>${runPairs(pairs)}</p><p>Which bone forms the forehead?<br>The frontal bone</p><p>Which nerve supplies the diaphragm?<br>The phrenic nerve</p>`;
}

const LINE_BREAK_PAIRERS: {
  name: string;
  pair: (html: string) => string;
}[] = [
  {
    name: 'pairs a question with a wide line-break answer',
    pair: pairWordQuestionParagraphs,
  },
  {
    name: 'splits a wide line-break answer with the line-break layout',
    pair: (html) => forceWordLayout(html, 'line-break'),
  },
];

function page(body: string): string {
  return `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;
}

function parse(html: string, settings: CardOption): DeckParser {
  return new DeckParser({
    name: 'notes.html',
    settings,
    files: [{ name: 'notes.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

describe('lookups inside one wide paragraph', () => {
  it('slices a front out of it in linear time', () => {
    const ratio = growth((pairs) => {
      const dom = cheerio.load(`<p>Term - ${runPairs(pairs)}</p>`);
      const paragraph = dom('p').get(0) as Element;
      return () => {
        sliceElementHtml(dom, paragraph, 0, 4);
      };
    });
    expect(ratio).toBeLessThan(MAX_RATIO);
  }, 30_000);

  it('slices a front out of it in linear time when it holds a template', () => {
    const ratio = growth((pairs) => {
      const dom = cheerio.load(
        `<p>Term - <template><b>t</b></template>${runPairs(pairs)}</p>`
      );
      const paragraph = dom('p').get(0) as Element;
      return () => {
        sliceElementHtml(dom, paragraph, 0, 4);
      };
    });
    expect(ratio).toBeLessThan(MAX_RATIO);
  }, 30_000);

  it('finds the emphasised front for the paragraphs rule in linear time', () => {
    const ratio = growth((pairs) => {
      const dom = cheerio.load(
        `<p>The mitochondrion produces most of the energy ${runPairs(pairs)}</p>`
      );
      return () => {
        induceCardsFromDom(dom, 'paragraphs');
      };
    });
    expect(ratio).toBeLessThan(MAX_RATIO);
  }, 30_000);

  it('pairs a Word question paragraph in linear time', () => {
    const ratio = growth((pairs) => {
      const html = `<p>Question: What does ${runPairs(pairs)} make? Answer: energy</p><p>Question: Which organelle? Answer: the mitochondrion</p>`;
      return () => {
        pairWordQuestionParagraphs(html);
      };
    }, 1);
    expect(ratio).toBeLessThan(MAX_RATIO);
  }, 120_000);

  it.each(LINE_BREAK_PAIRERS)(
    '$name in linear time',
    ({ pair }) => {
      const ratio = growth((pairs) => {
        const html = lineBreakQuestions(pairs);
        return () => {
          pair(html);
        };
      }, 1);
      expect(ratio).toBeLessThan(MAX_RATIO);
    },
    120_000
  );

  it('checks a toggle header for media in linear time', () => {
    const settings = new CardOption({ cherry: 'false' });
    const ratio = growthBetween(
      TOGGLE_SMALL,
      TOGGLE_LARGE,
      (pairs) => {
        const html = page(
          `<ul class="toggle"><li><details open=""><summary>Define ${runPairs(pairs)}</summary><p>Movement of water</p></details></li></ul>`
        );
        return () => {
          parse(html, settings);
        };
      },
      1
    );
    expect(ratio).toBeLessThan(TOGGLE_MAX_RATIO);
  }, 120_000);
});

describe('a question with a wide line-break answer', () => {
  it.each(LINE_BREAK_PAIRERS)('$name into one card', ({ pair }) => {
    expect(pair(lineBreakQuestions(3))).toContain(
      '<details><summary>Which organelle makes energy?</summary><p><strong>b0</strong><em>i0</em><strong>b1</strong><em>i1</em><strong>b2</strong><em>i2</em></p></details>'
    );
  });
});

describe('template content in an upload', () => {
  it('does not count an image inside a template as a toggle header', () => {
    const parser = parse(
      page(
        '<ul class="toggle"><li><details open=""><summary><template><img src="x.png"></template></summary><p>The mitochondrion</p></details></li></ul><ul class="toggle"><li><details open=""><summary>Define osmosis</summary><p>Movement of water</p></details></li></ul>'
      ),
      new CardOption({ cherry: 'false' })
    );
    expect(parser.payload[0].cards.map((card) => card.back)).toEqual([
      expect.stringContaining('Movement of water'),
    ]);
  });

  it('does not take a bold term inside a template as the paragraphs front', () => {
    const dom = cheerio.load(
      '<p>The x<template><b>Termy</b></template> mitochondrion produces most of the energy a cell uses.</p>'
    );
    const [card] = induceCardsFromDom(dom, 'paragraphs');
    expect(card.name).not.toBe('Termy');
  });
});

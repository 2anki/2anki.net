import * as cheerio from 'cheerio';

export function previewTextOf(html: string): string {
  const $ = cheerio.load(html);
  $('style, script, head, link').remove();
  return $.root().text();
}

function trimTrailingSpacesAndTabs(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) {
    end -= 1;
  }
  return line.slice(0, end);
}

function trimLineEnds(text: string): string {
  return text.split('\n').map(trimTrailingSpacesAndTabs).join('\n');
}

export function attachmentTextOf(html: string): string {
  const $ = cheerio.load(html);
  $('script, style').remove();
  return trimLineEnds($.root().text())
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

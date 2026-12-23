import * as cheerio from 'cheerio';
import { splitMultiToggleLists } from './splitMultiToggleLists';

describe('splitMultiToggleLists', () => {
  it('splits three toggles into three lists in document order', () => {
    const dom = cheerio.load(`
      <ul class="toggle">
        <li><details><summary>Question one</summary></details></li>
        <li><details><summary>Question two</summary></details></li>
        <li><details><summary>Question three</summary></details></li>
      </ul>
    `);

    splitMultiToggleLists(dom);

    const lists = dom('ul.toggle');
    expect(lists.length).toBe(3);
    expect(
      lists.toArray().map((list) => dom(list).find('summary').text())
    ).toEqual(['Question one', 'Question two', 'Question three']);
  });

  it('keeps the id only on the original list and copies other attributes', () => {
    const dom = cheerio.load(`
      <ul id="questions" class="toggle study" data-topic="biology">
        <li><details><summary>Question one</summary></details></li>
        <li><details><summary>Question two</summary></details></li>
        <li><details><summary>Question three</summary></details></li>
      </ul>
    `);

    splitMultiToggleLists(dom);

    expect(
      dom('ul')
        .toArray()
        .map((list) => dom(list).attr())
    ).toEqual([
      { id: 'questions', class: 'toggle study', 'data-topic': 'biology' },
      { class: 'toggle study', 'data-topic': 'biology' },
      { class: 'toggle study', 'data-topic': 'biology' },
    ]);
  });

  it('keeps a plain item with the preceding toggle', () => {
    const dom = cheerio.load(`
      <ul class="toggle">
        <li><details><summary>Question one</summary></details></li>
        <li>Extra information</li>
        <li><details><summary>Question two</summary></details></li>
      </ul>
    `);

    splitMultiToggleLists(dom);

    expect(
      dom('ul.toggle')
        .toArray()
        .map((list) =>
          dom(list)
            .children('li')
            .toArray()
            .map((item) => dom(item).text())
        )
    ).toEqual([['Question one', 'Extra information'], ['Question two']]);
  });

  it('leaves a single-toggle list unchanged', () => {
    const dom = cheerio.load(`
      <ul class="toggle" id="question">
        <li>
          <details>
            <summary>Question one</summary>
            <p>Answer one</p>
          </details>
        </li>
      </ul>
    `);
    const before = dom('body').html();

    splitMultiToggleLists(dom);

    expect(dom('body').html()).toBe(before);
  });

  it('leaves a multi-toggle list nested inside details unchanged', () => {
    const dom = cheerio.load(`
      <details>
        <summary>Outer question</summary>
        <ul class="toggle">
          <li><details><summary>Question one</summary></details></li>
          <li><details><summary>Question two</summary></details></li>
        </ul>
      </details>
    `);
    const before = dom('body').html();

    splitMultiToggleLists(dom);

    expect(dom('body').html()).toBe(before);
  });
});

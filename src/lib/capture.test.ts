// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { blocksFromHtml, blocksFromNode, captureSelection } from './capture';

const BASE = 'https://a.test/dir/page';
const read = (html: string) => blocksFromHtml(html, BASE);
/** Short form: [type, text] for each block. */
const brief = (html: string) =>
  read(html).map((block) => [block.type, block.spans.map((span) => span.text).join('')]);

describe('blocksFromHtml', () => {
  it('maps each kind of block', () => {
    expect(
      brief(
        '<h1>A</h1><h2>B</h2><h3>C</h3><h5>D</h5><p>E</p><div>F</div><blockquote><p>G</p></blockquote>',
      ),
    ).toEqual([
      ['heading_1', 'A'],
      ['heading_2', 'B'],
      ['heading_3', 'C'],
      ['heading_3', 'D'],
      ['paragraph', 'E'],
      ['paragraph', 'F'],
      ['quote', 'G'],
    ]);
  });

  it('flattens nested lists and keeps an item with two paragraphs whole', () => {
    expect(brief('<ol><li>a<ul><li>b</li></ul></li><li><p>c</p>\n<p>d</p></li></ol>')).toEqual([
      ['numbered_list_item', 'a'],
      ['bulleted_list_item', 'b'],
      ['numbered_list_item', 'c\nd'],
    ]);
  });

  it('keeps lines and indents in code, as plain text', () => {
    expect(read('<pre><code>if (<b>x</b>) {\n  y\n}\n</code></pre>')).toEqual([
      { type: 'code', spans: [{ text: 'if (x) {\n  y\n}' }] },
    ]);
    expect(brief('<pre><div>a</div><div>  b</div></pre>')).toEqual([['code', 'a\n  b']]);
  });

  it('reads marks, and merges neighbours that match', () => {
    expect(read('<p>a <b>b</b><strong>c</strong> <i>d</i><s>e</s><code>f</code></p>')[0]?.spans).toEqual([
      { text: 'a ' },
      { text: 'bc', bold: true },
      { text: ' ' },
      { text: 'd', italic: true },
      { text: 'e', strikethrough: true },
      { text: 'f', code: true },
    ]);
  });

  it('collapses whitespace, keeps br, drops empty blocks', () => {
    expect(brief('<p>\n  a\n  <b> b </b> c<br> d </p><p> &nbsp; </p><div><br></div>')).toEqual([
      ['paragraph', 'a b c\nd'],
    ]);
  });

  it('makes links absolute and drops unsafe ones', () => {
    expect(
      read(
        '<p><a href="../x">a</a><a href="javascript:alert(1)">b</a><a href="data:text/html,x">c</a></p>',
      )[0]?.spans,
    ).toEqual([{ text: 'a', link: 'https://a.test/x' }, { text: 'bc' }]);
  });

  it('skips hidden and non-text elements', () => {
    expect(
      brief(
        '<p>a<script>x</script><style>x</style><noscript>x</noscript><template>x</template>' +
          '<svg><text>x</text></svg><object>x</object><span hidden>x</span>' +
          '<span aria-hidden="true">x</span><span style="display: none">x</span>b</p>',
      ),
    ).toEqual([['paragraph', 'ab']]);
  });

  it('skips frames', () => {
    const frame = document.createElement('iframe');
    frame.append('x');
    expect(blocksFromNode(frame, BASE)).toEqual([]);
  });

  it('keeps table cells apart and rows on their own', () => {
    expect(brief('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>')).toEqual([
      ['paragraph', 'a b'],
      ['paragraph', 'c'],
    ]);
  });
});

describe('captureSelection', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  function select(html: string, from: string, start: number, to = from, end?: number) {
    document.body.innerHTML = html;
    const text = (selector: string) => {
      const node = document.querySelector(selector)?.firstChild;
      if (!node) throw new Error(`No text in ${selector}`);
      return node;
    };
    const range = document.createRange();
    range.setStart(text(from), start);
    range.setEnd(text(to), end ?? text(to).nodeValue?.length ?? 0);
    window.getSelection()?.addRange(range);
    return captureSelection()?.blocks;
  }

  it('gives one paragraph for part of a paragraph', () => {
    expect(select('<p>one <b>two</b> three</p>', 'p', 1, 'b', 2)).toEqual([
      { type: 'paragraph', spans: [{ text: 'ne ' }, { text: 'tw', bold: true }] },
    ]);
  });

  it.each([
    ['<h2>hello</h2>', 'h2', 'heading_2'],
    ['<blockquote><p>hello</p></blockquote>', 'p', 'quote'],
    ['<ol><li>hello</li></ol>', 'li', 'numbered_list_item'],
    ['<pre>hello</pre>', 'pre', 'code'],
  ])('keeps the type for part of %s', (html, selector, type) => {
    expect(select(html, selector, 1, selector, 3)).toEqual([{ type, spans: [{ text: 'el' }] }]);
  });

  it('keeps the link when only part of it is selected', () => {
    expect(select('<p><a href="https://a.test/">hello</a></p>', 'a', 0, 'a', 2)?.[0]).toMatchObject({
      spans: [{ text: 'he', link: 'https://a.test/' }],
    });
  });

  it('spans several blocks', () => {
    expect(
      select('<h2>head</h2><ul><li id="a">one</li><li id="b">two</li></ul>', 'h2', 2, '#b', 1),
    ).toEqual([
      { type: 'heading_2', spans: [{ text: 'ad' }] },
      { type: 'bulleted_list_item', spans: [{ text: 'one' }] },
      { type: 'bulleted_list_item', spans: [{ text: 't' }] },
    ]);
  });

  function selectField(html: string) {
    document.body.innerHTML = html;
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
    field?.focus();
    field?.select();
    return captureSelection();
  }

  it('reads a focused text field', () => {
    expect(selectField('<textarea>one\n\ntwo</textarea>')?.blocks).toEqual([
      { type: 'paragraph', spans: [{ text: 'one' }] },
      { type: 'paragraph', spans: [{ text: 'two' }] },
    ]);
    expect(selectField('<input type="text" value="hey">')?.blocks).toHaveLength(1);
  });

  it.each([
    '<input type="password" value="secret">',
    '<input type="text" autocomplete="current-password" value="secret">',
    '<input type="text" autocomplete="one-time-code" value="123456">',
  ])('never reads %s', (html) => {
    expect(selectField(html)).toBeNull();
  });

  it('names the source without a login in the address', () => {
    document.title = 'Page';
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      'https://user:pw@a.test/x?y=1',
    );
    select('<p>hello</p>', 'p', 0);
    expect(captureSelection()?.source).toEqual({ title: 'Page', url: 'https://a.test/x?y=1' });
  });

  it('gives null when nothing is selected', () => {
    document.body.innerHTML = '<p>hello</p>';
    expect(captureSelection()).toBeNull();
  });
});

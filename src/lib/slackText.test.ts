import { describe, expect, it } from "vitest";
import { slackMrkdwn } from "./slackText";

function body(html: string): Element {
  const el = document.createElement("div");
  el.className = "markdown-body";
  el.innerHTML = html;
  return el;
}

describe("slackMrkdwn", () => {
  it("writes inline formatting, links and headings the way Slack reads them", () => {
    const text = slackMrkdwn(
      body(
        '<h1>Release <em>notes</em></h1><p>Some <strong>bold </strong>and <em>italic</em>, <del>gone</del>, <code>a &lt; b</code> and <a href="https://example.com/x?a=1">a link</a> or <a href="https://example.com">https://example.com</a>.</p>',
      ),
    );
    expect(text).toBe(
      "*Release _notes_*\n\nSome *bold* and _italic_, ~gone~, `a &lt; b` and <https://example.com/x?a=1|a link> or <https://example.com>.\n",
    );
  });

  it("writes lists, nested lists, task items, quotes and code blocks", () => {
    const text = slackMrkdwn(
      body(
        '<ul><li>one<ul><li>inner</li></ul></li><li><input type="checkbox" checked disabled> done</li></ul>' +
          '<ol start="3"><li>three</li><li>four</li></ol>' +
          "<blockquote><p>quoted</p><p>twice</p></blockquote>" +
          '<div class="code-block"><div class="code-block-header"><span>ts</span><button class="copy-btn">Copy</button></div><pre><code>if (a &amp;&amp; b) {}\n</code></pre></div>',
      ),
    );
    expect(text).toBe(
      `${[
        "• one\n    • inner\n• [x] done",
        "3. three\n4. four",
        "> quoted\n>\n> twice",
        "```\nif (a &amp;&amp; b) {}\n```",
      ].join("\n\n")}\n`,
    );
  });

  it("writes tables as rows, math as its TeX, and drops images and app chrome", () => {
    const text = slackMrkdwn(
      body(
        "<table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>a</td><td>1</td></tr></tbody></table>" +
          '<p><span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span class="katex-html">x2</span></span></p>' +
          '<p><img src="data:image/png;base64,AA" alt="local"> <img src="https://example.com/c.png" alt="cat"></p>' +
          '<div class="review-card">Summary card</div><span class="remote-images-banner">bar</span>',
      ),
    );
    expect(text).toBe(
      "*Name* | *Value*\na | 1\n\n`x^2`\n\nlocal <https://example.com/c.png|cat>\n",
    );
    expect(text).not.toContain("<!doctype");
    expect(text).not.toContain("Summary card");
  });

  it("writes a link by where it goes", () => {
    const text = slackMrkdwn(
      body(
        // A bare URL is written once, with or without a `&` in it.
        '<p><a href="https://a.com/?a=1&amp;b=2">https://a.com/?a=1&amp;b=2</a></p>' +
          '<p><a href="mailto:a@b.c">write</a> and <a href="https://a.com"></a>here</p>' +
          // Slack cannot follow a link into the document or to a file beside it.
          '<p><a href="./other.md">other</a>, <a href="#sec">sec</a>, <a>none</a></p>' +
          // `|` and `>` would end the URL or the label early.
          '<p><a href="https://a.com/x|y<z>">a | b</a></p>' +
          '<p><img src="https://e.com/a.png" alt=""> <img src="x.png"></p>',
      ),
    );
    expect(text).toBe(
      `${[
        "<https://a.com/?a=1&b=2>",
        "<mailto:a@b.c|write> and <https://a.com>here",
        "other, sec, none",
        "<https://a.com/x%7Cy%3Cz%3E|a / b>",
        "<https://e.com/a.png>",
      ].join("\n\n")}\n`,
    );
  });

  it("keeps line breaks, keys and the other tags for bold, italic and strike", () => {
    expect(
      slackMrkdwn(
        body(
          "<p>one<br>two  <br>  three</p>" +
            "<p><kbd>Ctrl</kbd> <b>b</b> <i>i</i> <s>s</s> <strong> </strong>x</p>" +
            "<p><strong>a <em>b</em></strong> a&lt;b&gt; &amp; c<!-- note --></p>",
        ),
      ),
    ).toBe("one\ntwo\nthree\n\n`Ctrl` *b* _i_ ~s~ x\n\n*a _b_* a&lt;b&gt; &amp; c\n");
  });

  it("writes open task items, loose items and lists numbered from anywhere", () => {
    expect(
      slackMrkdwn(
        body(
          '<ul><li><input type="checkbox" disabled> todo</li><li><input type="text">typed</li><li></li></ul>' +
            "<ul><li><p>one</p><p>more</p></li><li><p>two</p><pre><code>c\n</code></pre></li></ul>" +
            '<ol start="x"><li>a<ol><li>b<ul><li>c</li></ul></li></ol></li></ol><ol start="0"><li>z</li></ol>' +
            "<ul></ul>",
        ),
      ),
    ).toBe(
      `${[
        "• [ ] todo\n• typed\n• ",
        "• one\n  more\n• two\n  ```\n  c\n  ```",
        "1. a\n    1. b\n        • c",
        "0. z",
      ].join("\n\n")}\n`,
    );
  });

  it("writes rules, quoted lists and code, display math and folded sections", () => {
    expect(
      slackMrkdwn(
        body(
          "<p>a</p><hr>" +
            "<blockquote><ul><li>x</li><li>y</li></ul><pre><code>p\n\nq\n</code></pre></blockquote><blockquote></blockquote>" +
            '<span class="katex-display"><span class="katex"><span class="katex-mathml"><math><annotation encoding="application/x-tex">\\int x</annotation></math></span><span class="katex-html">∫x</span></span></span>' +
            "<details><summary>More</summary><p>body</p></details>",
        ),
      ),
    ).toBe(
      `${[
        "a",
        "----",
        "> • x\n> • y\n>\n> ```\n> p\n>\n> q\n> ```",
        "`\\int x`",
        "More",
        "body",
      ].join("\n\n")}\n`,
    );
  });

  it("writes a heading as one bold line and skips one with no text", () => {
    // A heading of nothing but `*` was an empty block: two blank lines.
    expect(
      slackMrkdwn(
        body(
          "<p>before</p><h2></h2><h2>*</h2><h3>a <strong>b</strong> <code>c</code></h3><p>after</p>",
        ),
      ),
    ).toBe("before\n\n*a b `c`*\n\nafter\n");
  });

  it("leaves a diagram's drawing out and keeps table cells on one row", () => {
    expect(
      slackMrkdwn(
        body(
          '<div class="mermaid-block"><svg><text>node</text></svg></div>' +
            "<table><tr><th>A <em>b</em></th><th></th></tr><tr><td>x<br>y</td><td><code>a|b</code></td></tr></table><table></table>",
        ),
      ),
    ).toBe("*A _b_* | \nx y | `a|b`\n");
  });

  it("is empty for a document with no text of its own", () => {
    expect(slackMrkdwn(body(""))).toBe("");
    expect(slackMrkdwn(body('<div class="review-card">Summary</div><p> </p>'))).toBe(
      "",
    );
  });
});

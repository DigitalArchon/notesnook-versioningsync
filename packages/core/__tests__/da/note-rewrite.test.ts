/*
This file is part of Digital Archon's unofficial fork of Notesnook

Copyright (C) 2026 Digital Archon

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import { expect, test, vi } from "vitest";
import { databaseTest } from "../utils/index.js";
import { linesOf, markdownToHtml } from "../../src/da/markdown.js";
import { noteToMarkdown, rewriteNote } from "../../src/da/note-rewrite.js";
import { NoteTools } from "../../src/da/note-tools.js";

/** What the editor stores that Markdown can't hold, or that it writes its own way. */
const PARTS: Record<string, string> = {
  marks: `<p>a <strong>bold</strong> <em>it</em> <u>under</u> <s>gone</s> <span style="color: rgb(255,0,0);">red</span> x<sup>2</sup> <code>c\`d</code> <strong><em>both</em></strong></p>`,
  signs: `<p>[2] and 5 * 3 * 2, file_name_x, a &lt;b&gt; &amp;amp; &amp; C:\\dir\\new \`tick</p>`,
  centred: `<p style="text-align: center;">mid</p>`,
  breaks: `<p>one<br>two<br>  three</p>`,
  tasks: `<ul class="checklist"><li class="checklist--item"><p>t1</p></li><li class="checklist--item checked"><p>t2</p></li></ul>`,
  outline: `<ul data-type="outlineList"><li data-type="outlineListItem"><p>o</p><ul data-type="outlineList"><li data-type="outlineListItem"><p>in</p></li></ul></li></ul>`,
  list: `<ul><li><p>a</p><ul><li><p>b</p></li></ul></li><li><p>c</p><p>more</p></li></ul>`,
  again: `<ul><li><p>another list, right after</p></li></ul>`,
  numbered: `<ol start="3"><li><p>x</p></li><li><p>y</p></li></ol>`,
  callout: `<div class="callout" data-callout-type="note"><h4>Note</h4><p>inside</p></div>`,
  code: `<pre class="language-js" data-indent-type="space" data-indent-length="2"><code>let a = \`x\`;\n\n\`\`\`\nfence\n  in</code></pre>`,
  formula: `<p>q <span class="math-inline math-node">x^2_1</span> z</p>`,
  formulas: `<div class="math-block math-node">\\frac{a}{b}\n\nc</div>`,
  quote: `<blockquote><p>q1</p><p>q2</p><ul><li><p>in it</p></li></ul></blockquote>`,
  rule: `<hr>`,
  table: `<table><tbody><tr><th colspan="2"><p>h</p></th></tr><tr><td style="background-color: red"><p>a|b</p><p>second</p></td><td><p>c</p></td></tr></tbody></table>`,
  embed: `<iframe src="https://www.youtube.com/embed/x" width="100" height="50"></iframe>`,
  links: `<p><a href="https://e.com/a_(b)?q=[1]&amp;x=(2)" title="T">a [link]</a> <a href="nn://note/123">n</a> https://bare.example/x_y_z</p>`,
  empty: `<p></p>`,
  empties: `<p></p><p></p>`,
  heading: `<h2>H *2* C#</h2>`,
  folded: `<h3 data-collapsed="true">Folded</h3>`,
  dash: `<p>- dash</p>`,
  number: `<p>12) not a list</p>`,
  bars: `<p>| pipe | x |</p>`,
  ticks: `<p>\`\`\`</p>`,
  setext: `<p>===</p>`,
  plain: `<p>Just text.</p>`
};
const parts = Object.values(PARTS);

test("a note written back as it was read is the very same", async () => {
  for (const [name, html] of Object.entries(PARTS))
    expect(await rewriteNote(html, await noteToMarkdown(html)), name).toBe(
      html
    );
  const all = parts.join("");
  expect(await rewriteNote(all, await noteToMarkdown(all))).toBe(all);
  const other = [...parts].reverse().join("");
  expect(await rewriteNote(other, await noteToMarkdown(other))).toBe(other);
});

test("a part that is changed leaves every other as it was", async () => {
  for (const [name, html] of Object.entries(PARTS)) {
    const note = `<p>first</p>${html}<p>CHANGE me</p>${html}<p>last</p>`;
    const markdown = await noteToMarkdown(note);
    expect(await rewriteNote(note, markdown.replace("CHANGE me", "done")), name)
      // prettier-ignore
      .toBe(`<p>first</p>${html}<p>done</p>${html}<p>last</p>`);
    expect(
      await rewriteNote(note, `# Top\n\n${markdown}\n\nBottom`),
      name
    ).toBe(`<h1>Top</h1>${note}<p>Bottom</p>`);
  }
});

test("parts taken out, added and changed at once", async () => {
  const [red, note, sum] = [PARTS.marks, PARTS.callout, PARTS.formula];
  const html = `${red}<p>out</p>${note}<p>former</p>${sum}<p>z</p>`;
  const markdown = (await noteToMarkdown(html))
    .replace("out\n\n", "")
    .replace("former", "new\n\n- and\n- more");
  expect(await rewriteNote(html, markdown)).toBe(
    `${red}${note}<p>new</p><ul><li><p>and</p></li><li><p>more</p></li></ul>${sum}<p>z</p>`
  );
  expect(await rewriteNote(html, "All else")).toBe("<p>All else</p>");
  expect(await rewriteNote("", "New")).toBe("<p>New</p>");
  expect(await rewriteNote(html, "")).toBe("");
});

test("a tool that leaves out Markdown's own signs changes nothing by it", async () => {
  const html = `<p>file_name and 5 * 3, <span style="color: red;">red</span></p>`;
  expect(await noteToMarkdown(html)).toContain("file\\_name");
  expect(await rewriteNote(html, "file_name and 5 * 3, red")).toBe(html);
});

test("the tools: written back as read, a note isn't touched", async () => {
  const db = await databaseTest();
  const html = parts.join("");
  const id = (await db.notes.add({
    title: "All",
    content: { type: "tiptap", data: html }
  })) as string;
  const approve = vi.fn(async () => true);
  const tools = new NoteTools(
    db,
    { id: "p", name: "P", everything: "write", rules: {}, askFirst: true },
    "X",
    { approve, isBusy: () => false, used: () => {} }
  );
  const data = async () => (await db.content.findByNoteId(id))!.data;
  const before = await data();
  const { text } = await tools.call("read_note", { id });
  const markdown = text.slice(text.indexOf("\n\n") + 2);
  expect(await tools.call("update_note", { id, markdown })).toEqual({
    text: `"All" reads like that already.`
  });
  expect(approve).not.toHaveBeenCalled();
  expect(await data()).toBe(before);

  // what is asked about is what the note becomes
  await tools.call("update_note", {
    id,
    markdown: markdown.replace("Just text.", "* Else")
  });
  const [change] = approve.mock.calls[0] as any;
  expect(change.before).toBe(markdown);
  expect(change.after).toBe(markdown.replace("Just text.", "- Else"));
  expect((await data()).startsWith(before.slice(0, -60))).toBe(true);
});

test("Markdown's own rules", () => {
  const cases: [string, string][] = [
    ["\\[2\\] 5 \\* 3, a\\_b \\\\ C:\\dir", "<p>[2] 5 * 3, a_b \\ C:\\dir</p>"],
    [
      "&lt;b&gt; &amp; &#35; &nope; &",
      "<p>&lt;b&gt; &amp; # &amp;nope; &amp;</p>"
    ],
    ["`&lt; \\*` ``a`b``", "<p><code>&amp;lt; \\*</code> <code>a`b</code></p>"],
    [
      "***both*** **a *b* c** _x_ a_b_c 2*3*4",
      "<p><em><strong>both</strong></em> <strong>a <em>b</em> c</strong> <em>x</em> a_b_c 2<em>3</em>4</p>"
    ],
    ["**open *and `**` not", "<p>**open *and <code>**</code> not</p>"],
    [
      "~~no~~ ~one~ x<sup>2</sup> H<sub>2</sub>O <u>**u**</u> </s>",
      "<p><s>no</s> ~one~ x<sup>2</sup> H<sub>2</sub>O <u><strong>u</strong></u> &lt;/s&gt;</p>"
    ],
    [
      "<b onclick=x>no</b> <script>x</script>",
      "<p>&lt;b onclick=x&gt;no&lt;/b&gt; &lt;script&gt;x&lt;/script&gt;</p>"
    ],
    ["one  \ntwo\\\nthree<br>four", "<p>one<br>two<br>three<br>four</p>"],
    ["## C#\n### Closed ##\n#hash", "<h2>C#</h2><h3>Closed</h3><p>#hash</p>"],
    ["Title\n===\nSub\n---\n---", "<h1>Title</h1><h2>Sub</h2><hr>"],
    [
      "3. x\n4. y\n\ntext\n1984. A year",
      '<ol start="3"><li><p>x</p></li><li><p>y</p></li></ol><p>text<br>1984. A year</p>'
    ],
    [
      "1. a\n\n   ```sh\n   ls\n\n   cd\n   ```\n\n2. b",
      '<ol><li><p>a</p><pre class="language-sh"><code>ls\n\ncd</code></pre></li><li><p>b</p></li></ol>'
    ],
    [
      "- a\n  goes on\n  - in\n\n    deep\n- b\n\nout",
      "<ul><li><p>a<br>goes on</p><ul><li><p>in</p><p>deep</p></li></ul></li><li><p>b</p></li></ul><p>out</p>"
    ],
    [
      "text\n| a | b |\n|---|:-:|\n| `x\\|y` | \\* |\n| only |",
      "<p>text</p><table><tbody><tr><th><p>a</p></th><th><p>b</p></th></tr><tr><td><p><code>x|y</code></p></td><td><p>*</p></td></tr><tr><td><p>only</p></td><td><p></p></td></tr></tbody></table>"
    ],
    ["````\n```\nx\n```\n````", "<pre><code>```\nx\n```</code></pre>"],
    [
      "> q\n> - l\n\n> r",
      "<blockquote><p>q</p><ul><li><p>l</p></li></ul></blockquote><blockquote><p>r</p></blockquote>"
    ]
  ];
  for (const [markdown, html] of cases)
    expect(markdownToHtml(markdown), markdown).toBe(html);
});

test("links", () => {
  const a = (url: string, label: string) =>
    `<p><a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${label}</a></p>`;
  const cases: [string, string][] = [
    ["[docs](https://e.com/a_(b))", a("https://e.com/a_(b)", "docs")],
    [
      "[A \\[t\\]\\(x\\)](https://e.com/q?a=1&b=2)",
      a("https://e.com/q?a=1&amp;b=2", "A [t](x)")
    ],
    ['[a [b]](<https://e.com/a b> "T")', a("https://e.com/a b", "a [b]")],
    [
      "[**b** _i_](https://e.com)",
      a("https://e.com", "<strong>b</strong> <em>i</em>")
    ],
    ["<https://e.com/x_y_z>", a("https://e.com/x_y_z", "https://e.com/x_y_z")],
    ["[](https://e.com)", a("https://e.com", "https://e.com")],
    ["![alt](https://e.com/p.png)", a("https://e.com/p.png", "alt")],
    ["[![alt](https://e.com/p.png)](https://e.com)", a("https://e.com", "alt")],
    ["[x](nn://note/1)", a("nn://note/1", "x")]
  ];
  for (const [markdown, html] of cases)
    expect(markdownToHtml(markdown), markdown).toBe(html);
  for (const markdown of [
    "[x](javascript:alert(1))",
    "[x](&#106;avascript:alert(1))",
    "[x](java\nscript:alert(1))",
    "[x](data:text/html,x)",
    "<javascript:alert(1)>",
    '[x](https://e.com" onclick="x)',
    "![x](file:///etc/passwd)"
  ])
    expect(markdownToHtml(markdown), markdown).not.toMatch(
      /href="(?!https:\/\/)|<img|<[^>]*" onclick/
    );
});

test("only pictures given with the text are pictures", () => {
  const src = "data:image/png;base64,AAAA";
  const pictures = new Map([["shot.png", src]]);
  const img = `<img src="${src}" alt="A &quot;shot&quot;" data-filename="shot.png" data-mime="image/png">`;
  expect(
    markdownToHtml(
      'before ![A "shot"](shot.png) after\n\n![x](other.png)\n\n- ![A "shot"](shot.png)',
      pictures
    )
  ).toBe(
    `<p>before</p>${img}<p>after</p><p>![x](other.png)</p><ul><li>${img}</li></ul>`
  );
  expect(markdownToHtml("![x](shot.png)")).toBe("<p>![x](shot.png)</p>");
});

test("whatever a tool sends, it is well formed, safe, and soon done", () => {
  const bits =
    'a |*|**|_|__|~~|`|``|```\n|[|]|(|)|](https://e.com)|![|<|>|<s>|</s>|<u>|</u>|<br>|\\|&lt;|&|"|\n|\n\n|- |1. |  |    |# |> |\n|---|\n|| x |'.split(
      "|"
    );
  let seed = 7;
  const next = (n: number) =>
    (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 4000; i++) {
    let text = "";
    for (let j = next(40); j >= 0; j--) text += bits[next(bits.length)] || "|";
    const html = markdownToHtml(text);
    const open: string[] = [];
    for (const [, slash, name] of html.matchAll(/<(\/?)([a-z0-9]+)[^>]*>/g))
      if (slash) expect(open.pop(), JSON.stringify(text)).toBe(name);
      else if (!["br", "hr"].includes(name)) open.push(name);
    expect(open, JSON.stringify(text)).toEqual([]);
    expect(html).not.toMatch(/<(script|img|iframe|style)/);
  }
  const many = 100_000;
  for (const text of [
    "[",
    "![",
    "](",
    "*a",
    "*a_",
    "_a*",
    "**a*",
    "`".concat("a``"),
    "<s>",
    "</s>",
    "> ",
    "- ",
    "\n",
    "  \n",
    "&",
    "\\",
    "|",
    "|-",
    "# ",
    "a\n",
    "<",
    "[a](<",
    "~~",
    "- a\n",
    "1. a\n\n"
  ]) {
    const from = Date.now();
    markdownToHtml(text.repeat(many / text.length));
    expect(Date.now() - from, JSON.stringify(text)).toBeLessThan(3000);
  }
  expect(linesOf("a\r\nb\rc")).toEqual(["a", "b", "c"]);
});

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

import { beforeEach, expect, test, vi } from "vitest";
import { databaseTest, delay } from "../utils/index.js";
import type Database from "../../src/api/index.js";
import { AccessLevel, AccessProfile, NoteAccess } from "../../src/da/access.js";
import { markdownToHtml } from "../../src/da/markdown.js";
import {
  NoteTools,
  NoteToolsHooks,
  toolOfSession
} from "../../src/da/note-tools.js";

let db: Database;
let hooks: NoteToolsHooks & { [K in keyof NoteToolsHooks]: any };
beforeEach(async () => {
  db = await databaseTest();
  hooks = {
    approve: vi.fn(async () => true),
    isBusy: vi.fn(() => false),
    used: vi.fn()
  };
});

const profile = (
  everything: AccessLevel,
  rules: Record<string, AccessLevel> = {},
  askFirst = false
): AccessProfile => ({ id: "p", name: "P", everything, rules, askFirst });
const tools = (p: AccessProfile) => new NoteTools(db, p, "Claude Code", hooks);
const add = (title: string, text = `About ${title}.`) =>
  db.notes.add({
    title,
    content: { type: "tiptap", data: `<p>${text}</p>` }
  }) as Promise<string>;
const level = (p: AccessProfile, id: string) => new NoteAccess(db, p).level(id);
const body = async (id: string) =>
  ((await db.content.findByNoteId(id))?.data as string).replace(
    / data-block-id="[^"]*"/g,
    ""
  );

test("nothing is given until something is set", async () => {
  const id = await add("Diary");
  const t = tools(profile("none"));
  expect(await level(profile("none"), id)).toBe("none");
  expect((await t.call("search_notes", { query: "Diary" })).text).toBe(
    "No notes found."
  );
  expect((await t.call("list_notes")).text).toBe("No notes found.");
  expect((await t.call("list_notebooks")).text).toBe("No notebooks.");
  expect((await t.call("read_note", { id })).isError).toBe(true);
});

test("a rule on the note wins; of its groups the strictest does; then the default", async () => {
  const id = await add("Trip");
  const travel = await db.notebooks.add({ title: "Travel" });
  const secret = await db.tags.add({ title: "private" });
  const red = await db.colors.add({ title: "Red", colorCode: "#f00" });
  await db.notes.addToNotebook(travel!, id);

  expect(await level(profile("read"), id)).toBe("read");
  expect(
    await level(profile("none", { [`notebook:${travel}`]: "write" }), id)
  ).toBe("write");

  await db.relations.add({ type: "tag", id: secret! }, { type: "note", id });
  await db.relations.add({ type: "color", id: red! }, { type: "note", id });
  const rules = {
    [`notebook:${travel}`]: "write",
    [`color:${red}`]: "read",
    [`tag:${secret}`]: "none"
  } as const;
  expect(await level(profile("write", rules), id)).toBe("none");
  expect(
    await level(profile("none", { ...rules, [`note:${id}`]: "read" }), id)
  ).toBe("read");
});

test("a notebook's rule holds for the ones in it, unless they have their own", async () => {
  const outer = (await db.notebooks.add({ title: "Outer" }))!;
  const inner = (await db.notebooks.add({ title: "Inner" }))!;
  await db.relations.add(
    { type: "notebook", id: outer },
    { type: "notebook", id: inner }
  );
  const id = await add("Deep");
  await db.notes.addToNotebook(inner, id);
  expect(
    await level(profile("none", { [`notebook:${outer}`]: "read" }), id)
  ).toBe("read");
  expect(
    await level(
      profile("none", {
        [`notebook:${outer}`]: "write",
        [`notebook:${inner}`]: "none"
      }),
      id
    )
  ).toBe("none");
});

test("vault notes are never given, whatever the rules, open or not", async () => {
  const id = await add("Passport", "number 12345");
  await db.vault.create("password");
  await db.vault.add(id);
  await db.vault.unlock("password");
  const all = profile("write", { [`note:${id}`]: "write" });
  expect(await level(all, id)).toBe("none");
  const t = tools(all);
  expect((await t.call("search_notes", { query: "Passport" })).text).toBe(
    "No notes found."
  );
  expect((await t.call("list_notes")).text).not.toContain("Passport");
  for (const [name, args] of [
    ["read_note", { id }],
    ["append_to_note", { id, markdown: "x" }],
    ["update_note", { id, markdown: "x" }]
  ] as const)
    expect((await t.call(name, args)).isError).toBe(true);
});

test("a note that can't be read is the same as none", async () => {
  const hidden = await add("Hidden plan", "the tent");
  const shown = await add("Shown", "the tent");
  const secret = (await db.notebooks.add({ title: "Secret notebook" }))!;
  const tag = (await db.tags.add({ title: "hush" }))!;
  await db.notes.addToNotebook(secret, hidden);
  await db.relations.add(
    { type: "tag", id: tag },
    { type: "note", id: hidden }
  );
  const t = tools(profile("read", { [`note:${hidden}`]: "none" }));

  const answer = async (id: string) =>
    (await t.call("read_note", { id })).text.replace(id, "ID");
  expect(await answer(hidden)).toBe(await answer("0123456789abcdef01234567"));
  for (const [name, args] of [
    ["search_notes", { query: "tent" }],
    ["search_notes", { query: "Hidden" }],
    ["list_notes", {}],
    ["list_notes", { notebook: "Secret notebook" }],
    ["list_notes", { tag: "hush" }],
    ["list_notebooks", {}],
    ["list_tags", {}]
  ] as const) {
    const { text } = await t.call(name, args);
    for (const word of [hidden, "Hidden", "Secret notebook", "hush"])
      expect(text.replace(`"${(args as any).notebook}"`, "")).not.toContain(
        word
      );
  }
  expect((await t.call("search_notes", { query: "tent" })).text).toContain(
    shown
  );
});

test("notes in the trash, or deleted, don't exist", async () => {
  const id = await add("Old");
  await db.notes.moveToTrash(id);
  const t = tools(profile("write"));
  expect((await t.call("read_note", { id })).isError).toBe(true);
  expect((await t.call("list_notes")).text).toBe("No notes found.");
});

test("it searches, lists and reads what it may", async () => {
  const id = await add("Trip", "Boots, the blue tent, gas for the stove.");
  const travel = (await db.notebooks.add({ title: "Travel" }))!;
  await db.notes.addToNotebook(travel, id);
  const t = tools(profile("read"));
  const found = (await t.call("search_notes", { query: "tent" })).text;
  expect(found).toContain(`Trip [id: ${id}]`);
  expect(found).toContain("blue tent");
  expect(found).toContain("in Travel");
  expect((await t.call("list_notes", { notebook: "travel" })).text).toContain(
    id
  );
  expect((await t.call("list_notebooks")).text).toContain("Travel (1 notes)");
  expect((await t.call("read_note", { id })).text).toContain(
    "Boots, the blue tent"
  );
  expect(hooks.used).toHaveBeenCalledWith("read", [
    expect.objectContaining({ id, title: "Trip" })
  ]);
});

test("long notes come in parts, and lists have an end", async () => {
  const id = await add("Long", "word ".repeat(15_000));
  const t = tools(profile("read"));
  const first = (await t.call("read_note", { id })).text;
  expect(first.length).toBeLessThan(51_000);
  const offset = Number(first.match(/go on with offset (\d+)/)![1]);
  expect((await t.call("read_note", { id, offset })).text).not.toContain(
    "There is more"
  );
});

test("a list or a search says how many there are, of those it may read", async () => {
  for (let i = 0; i < 30; i++) await add(`Note ${i}`, "About tents.");
  const hidden = await add("Hidden", "About tents.");
  const t = tools(profile("read", { [`note:${hidden}`]: "none" }));
  const titles = (text: string) => text.match(/^.*(?= \[id: )/gm) || [];
  for (const [name, args] of [
    ["list_notes", {}],
    ["search_notes", { query: "tents" }]
  ] as const) {
    const first = (await t.call(name, { ...args, limit: 1000 })).text;
    expect(titles(first)).toHaveLength(20);
    expect(first).toContain(
      "(These are 1 to 20 of 30. For the next ones, use offset 20.)"
    );
    const rest = (await t.call(name, { ...args, limit: 20, offset: 20 })).text;
    expect(titles(rest)).toHaveLength(10);
    expect(rest).toContain("(These are 21 to 30 of 30.)");
    const all = new Set([...titles(first), ...titles(rest)]);
    expect(all.size).toBe(30);
    expect(all).not.toContain("Hidden");
    expect((await t.call(name, { ...args, offset: 30 })).text).toBe(
      "No more: there are 30 in all."
    );
  }
  // one that has all of them says nothing more, and odd offsets do no harm
  const few = (await t.call("search_notes", { query: '"Note 7"' })).text;
  expect(few).not.toContain("These are");
  for (const offset of [-5, "x", null, 1.5])
    expect((await t.call("list_notes", { offset })).text).toContain(" of 30.");
});

test("tools that write only work for a profile that may", async () => {
  const id = await add("Trip");
  const names = (p: AccessProfile) =>
    tools(p)
      .definitions()
      .map((d) => d.name);
  // always the same: many AI tools ask for them once
  expect(names(profile("read"))).toContain("create_note");
  expect(names(profile("none"))).toEqual(names(profile("write")));
  for (const name of names(profile("write")))
    expect(name).not.toMatch(/delete|trash|move|lock/);

  const t = tools(profile("read", { "notebook:x": "write" }));
  const refused = await t.call("append_to_note", { id, markdown: "x" });
  expect(refused).toMatchObject({
    isError: true,
    text: expect.stringContaining("not change it")
  });
  for (const [name, args] of Object.entries({
    create_note: { title: "New", markdown: "x" },
    append_to_note: { id, markdown: "x" },
    update_note: { id, markdown: "x" }
  }))
    expect(await tools(profile("read")).call(name, args)).toMatchObject({
      isError: true,
      text: expect.stringContaining("hasn't allowed you")
    });
  expect(await db.notes.all.count()).toBe(1);
  expect(await body(id)).toBe("<p>About Trip.</p>");
});

test("a note marked read only isn't changed", async () => {
  const id = await add("Fixed");
  await db.notes.readonly(true, id);
  expect(await level(profile("write"), id)).toBe("read");
});

test("changes are asked about, and a no changes nothing", async () => {
  const id = await add("Trip");
  hooks.approve.mockResolvedValue(false);
  const t = tools(profile("write", {}, true));
  for (const [name, args] of [
    ["append_to_note", { id, markdown: "More" }],
    ["update_note", { id, markdown: "Else", title: "New" }],
    ["create_note", { title: "Another", markdown: "x" }]
  ] as const)
    expect(await t.call(name, args)).toMatchObject({
      isError: true,
      text: "The user didn't allow this change."
    });
  expect(hooks.approve).toHaveBeenCalledTimes(3);
  expect(hooks.approve.mock.calls[0][0]).toMatchObject({
    kind: "append",
    before: "About Trip.",
    after: "About Trip.\n\nMore"
  });
  // a new title is something to be asked about too
  expect(hooks.approve.mock.calls[0][0].previousTitle).toBeUndefined();
  expect(hooks.approve.mock.calls[1][0]).toMatchObject({
    title: "New",
    previousTitle: "Trip"
  });
  expect(await body(id)).toBe("<p>About Trip.</p>");
  expect(await db.notes.all.count()).toBe(1);
  expect(await db.noteHistory.get(id).count()).toBe(0);
});

test("a change keeps what was there as a version, and says which tool made it", async () => {
  const id = await add("Trip", "Before");
  const t = tools(profile("write"));
  expect(
    (await t.call("update_note", { id, markdown: "# After\n\nText" })).isError
  ).toBeUndefined();
  await delay(5);
  expect(
    (await t.call("append_to_note", { id, markdown: "- one\n- two" })).isError
  ).toBeUndefined();
  expect(await body(id)).toMatch(
    /<h1>After<\/h1><p>Text<\/p><ul><li>.*one.*two/
  );

  const versions = await db.noteHistory
    .get(id)
    .items(undefined, { sortBy: "dateModified", sortDirection: "asc" });
  expect(versions.map((v) => toolOfSession(v.id))).toEqual([
    undefined,
    "claude code",
    "claude code"
  ]);
  await db.noteHistory.restore(versions[0].id);
  expect(await body(id)).toBe("<p>Before</p>");
});

test("a note being typed in, or changed while the user was asked, isn't overwritten", async () => {
  const id = await add("Trip");
  hooks.isBusy.mockReturnValue(true);
  expect(
    (
      await tools(profile("write")).call("append_to_note", {
        id,
        markdown: "x"
      })
    ).text
  ).toContain("writing in this note");
  hooks.isBusy.mockReturnValue(false);
  hooks.approve.mockImplementation(async () => {
    await db.notes.add({
      id,
      content: { type: "tiptap", data: "<p>Typed meanwhile</p>" }
    });
    return true;
  });
  const answer = await tools(profile("write", {}, true)).call("update_note", {
    id,
    markdown: "x"
  });
  expect(answer).toMatchObject({
    isError: true,
    text: expect.stringContaining("changed meanwhile")
  });
  expect(await body(id)).toBe("<p>Typed meanwhile</p>");
});

test("access taken away while the user was asked counts", async () => {
  const id = await add("Trip");
  let p = profile("write", {}, true);
  hooks.currentProfile = () => p;
  hooks.approve.mockImplementation(async () => {
    p = profile("none", {}, true);
    return true;
  });
  expect(
    (await tools(p).call("append_to_note", { id, markdown: "x" })).isError
  ).toBe(true);
  expect(await body(id)).toBe("<p>About Trip.</p>");
});

test("the text of a note with pictures isn't replaced, only added to", async () => {
  const id = await add("Photos");
  await db.relations.add(
    { type: "note", id },
    { type: "attachment", id: "0123456789abcdef01234567" }
  );
  const t = tools(profile("write"));
  expect((await t.call("update_note", { id, markdown: "x" })).text).toContain(
    "pictures or files"
  );
  expect(
    (await t.call("append_to_note", { id, markdown: "x" })).isError
  ).toBeUndefined();
});

test("new notes go only where the tool may write", async () => {
  const open = (await db.notebooks.add({ title: "Open" }))!;
  const closed = (await db.notebooks.add({ title: "Closed" }))!;
  const t = tools(profile("read", { [`notebook:${open}`]: "write" }));
  expect(
    (await t.call("create_note", { title: "A", markdown: "x" })).isError
  ).toBe(true);
  const no = await t.call("create_note", {
    title: "A",
    markdown: "x",
    notebook: "Closed"
  });
  const none = await t.call("create_note", {
    title: "A",
    markdown: "x",
    notebook: "Nowhere"
  });
  expect(no.text.replace("Closed", "")).toBe(none.text.replace("Nowhere", ""));
  const made = await t.call("create_note", {
    title: "A",
    markdown: "**x**",
    notebook: "open"
  });
  const id = made.text.match(/id: (\w+)/)![1];
  expect(await db.notebooks.notes(open)).toEqual([id]);
  expect(await db.notebooks.notes(closed)).toEqual([]);
  expect(await body(id)).toBe("<p><strong>x</strong></p>");
});

test("the title that is asked about is the one the note gets", async () => {
  const t = tools(profile("write", {}, true));
  const title = "x".repeat(500);
  await t.call("create_note", { title: `${title} and more`, markdown: "y" });
  expect(hooks.approve.mock.calls[0][0].title).toBe(title);
  const [note] = await db.notes.all.items();
  expect(note.title).toBe(title);
});

test("nonsense from a tool is answered, not thrown", async () => {
  const t = tools(profile("write"));
  for (const [name, args] of [
    ["read_note", {}],
    ["read_note", { id: 5 }],
    ["read_note", { id: "' OR 1=1 --" }],
    ["search_notes", { query: "" }],
    ["search_notes", { query: '"; DROP TABLE notes; --' }],
    ["search_notes", { query: "*" }],
    ["create_note", { title: ["x"], markdown: {} }],
    ["delete_note", { id: "x" }],
    ["constructor", {}]
  ] as const)
    await expect(t.call(name, args as any)).resolves.toHaveProperty("text");
});

test("Markdown becomes the editor's HTML", () => {
  expect(markdownToHtml("# Title\n\nOne **bold** and *soft*\nline")).toBe(
    "<h1>Title</h1><p>One <strong>bold</strong> and <em>soft</em><br>line</p>"
  );
  expect(markdownToHtml("- a\n- b\n  - c\n\n1. x\n2. y")).toBe(
    "<ul><li><p>a</p></li><li><p>b</p><ul><li><p>c</p></li></ul></li></ul><ol><li><p>x</p></li><li><p>y</p></li></ol>"
  );
  expect(markdownToHtml("- [ ] do\n- [x] done")).toBe(
    '<ul class="simple-checklist"><li class="simple-checklist--item"><p>do</p></li><li class="simple-checklist--item checked"><p>done</p></li></ul>'
  );
  expect(markdownToHtml("```js\nif (a < b) **x**\n```")).toBe(
    '<pre class="language-js"><code>if (a &lt; b) **x**</code></pre>'
  );
  expect(markdownToHtml("| a | b |\n|---|---|\n| 1 | 2 |")).toBe(
    "<table><tbody><tr><th><p>a</p></th><th><p>b</p></th></tr><tr><td><p>1</p></td><td><p>2</p></td></tr></tbody></table>"
  );
  expect(markdownToHtml("snake_case_name and 2 * 3 * 4")).toBe(
    "<p>snake_case_name and 2 * 3 * 4</p>"
  );
  expect(markdownToHtml("> quoted\n> more\n\n---")).toBe(
    "<blockquote><p>quoted<br>more</p></blockquote><hr>"
  );
});

test("nothing in Markdown can run or load anything", () => {
  const nasty = [
    "<script>alert(1)</script>",
    '<img src=x onerror="alert(1)">',
    "[x](javascript:alert(1))",
    "[x](data:text/html;base64,AAAA)",
    "![pixel](https://tracker.example/p.png)",
    '[x](https://a.example/"onmouseover="alert(1))',
    "`<b>`",
    '```"><script>\nx\n```',
    '# <iframe src="https://a.example">'
  ].join("\n\n");
  const html = markdownToHtml(nasty);
  expect(html).not.toMatch(/<(script|img|iframe|b)\b/i);
  expect(html).not.toMatch(/href="(javascript|data):/i);
  // no attribute but the ones this makes
  for (const [, attributes] of html.matchAll(/<\w+((?:\s[^<>]*)?)>/g))
    expect(attributes.replace(/ (href|target|rel|class)="[^"]*"/g, "")).toBe(
      ""
    );
});

test("creation checks the current tool after approval", async () => {
  const p = profile("write", {}, true);
  let current: AccessProfile | undefined = p;
  hooks.currentProfile = () => current;
  hooks.approve.mockImplementation(async () => {
    current = undefined;
    return true;
  });
  const result = await tools(p).call("create_note", {
    title: "Trip",
    markdown: "x"
  });
  expect(result.isError).toBe(true);
  expect(await db.notes.all.count()).toBe(0);
});

test("a rename during approval survives", async () => {
  const id = await add("Trip");
  hooks.approve.mockImplementation(async () => {
    await db.notes.add({ id, title: "Renamed" });
    return true;
  });
  const result = await tools(profile("write", {}, true)).call(
    "append_to_note",
    { id, markdown: "x" }
  );
  expect(result.isError).toBe(true);
  expect((await db.notes.note(id))?.title).toBe("Renamed");
});

test("two simultaneous requests cannot lose an acknowledged append", async () => {
  const id = await add("Trip");
  const parts = ["alpha", "bravo"];
  const results = await Promise.all(
    parts.map((markdown) =>
      tools(profile("write")).call("append_to_note", { id, markdown })
    )
  );
  expect(results.some((r) => !r.isError)).toBe(true);
  for (const [i, result] of results.entries()) {
    if (!result.isError) expect(await body(id)).toContain(parts[i]);
    else expect(result.text).toContain("changed meanwhile");
  }
  const versions = await db.noteHistory.get(id).items();
  expect(versions.filter((v) => toolOfSession(v.id))).toHaveLength(
    results.filter((r) => !r.isError).length
  );
});

test("successive appends at the same clock tick have distinct tool versions", async () => {
  const id = await add("Trip");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    for (const markdown of ["one", "two"]) {
      const result = await tools(profile("write")).call("append_to_note", {
        id,
        markdown
      });
      expect(result.isError).toBeUndefined();
    }
    const rows = await db.noteHistory.get(id).items();
    expect(
      rows.filter((v) => toolOfSession(v.id) === "claude code")
    ).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
});

test.each([true, false])(
  "undo keeps the current title even when text is missing or already in history (%s)",
  async (empty) => {
    const id = await db.notes.add({
      title: "Original",
      ...(empty
        ? {}
        : {
            content: { type: "tiptap" as const, data: "<p>Text</p>" },
            sessionId: "first"
          })
    });
    await db.notes.add({ id, title: "On phone" });
    const result = await tools(profile("write", {}, true)).call("update_note", {
      id,
      title: "Revised",
      markdown: "after"
    });
    expect(result.isError).toBeUndefined();
    const versions = await db.noteHistory.get(id).items();
    const prior = versions.find(
      (v) => !toolOfSession(v.id) && !v.id.endsWith("_first")
    );
    expect(prior).toBeDefined();
    await db.noteHistory.restore(prior!.id);
    expect((await db.notes.note(id))?.title).toBe("On phone");
  }
);

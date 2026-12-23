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
import { databaseTest, loginFakeUser } from "../utils/index.js";
import type Database from "../../src/api/index.js";
import { AccessLevel, AccessProfile } from "../../src/da/access.js";
import { AppTools } from "../../src/da/app-tools.js";
import { toolOfSession } from "../../src/da/note-tools.js";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const picture = (name: string) => ({ name, mime: "image/png", data: PNG });

let db: Database;
let hooks: { [name: string]: any };
let notebook: string;
beforeEach(async () => {
  db = await databaseTest();
  notebook = (await db.notebooks.add({ title: "DA Assistant" }))!;
  hooks = {
    approve: vi.fn(async () => true),
    isBusy: vi.fn(() => false),
    used: vi.fn(),
    canTurnSyncOff: vi.fn(async () => true),
    prepare: vi.fn(async (picture) => picture),
    open: vi.fn(async () => {})
  };
});

const profile = (
  rules: Record<string, AccessLevel> = { [`notebook:${notebook}`]: "write" },
  everything: AccessLevel = "none",
  askFirst = false
): AccessProfile => ({
  id: "p",
  name: "DA Assistant",
  everything,
  rules,
  askFirst
});
const app = (p = profile()) =>
  new AppTools(db, p, "DA Assistant", hooks as any);
const ask = async (name: string, args = {}, p = profile()) => {
  const { text, isError, data } = await app(p).call(name, args);
  return { text, isError, data: data as any };
};
const add = (title: string, text = `About ${title}.`) =>
  db.notes.add({
    title,
    content: { type: "tiptap", data: `<p>${text}</p>` }
  }) as Promise<string>;
const body = async (id: string) =>
  ((await db.content.findByNoteId(id))?.data as string).replace(
    / data-block-id="[^"]*"/g,
    ""
  );
const tagsOf = async (id: string) =>
  (await db.relations.to({ type: "note", id }, "tag").resolve()).map(
    (tag) => tag.title
  );

test("an app has nothing of what AI tools have, and is told what it may do", async () => {
  const names = app()
    .definitions()
    .map((tool) => tool.name);
  expect(names).toEqual(["connection", "find_notes", "save_note", "open_note"]);
  for (const name of ["create_note", "update_note", "read_note"])
    expect((await ask(name, { id: "x" })).isError).toBe(true);

  const inside = await db.notebooks.add({ title: "Work" });
  await db.relations.add(
    { type: "notebook", id: notebook },
    { type: "notebook", id: inside! }
  );
  const id = await add("Diary");
  expect((await ask("connection")).data).toEqual({
    isSignedIn: false,
    canTurnSyncOff: true,
    asksFirst: false,
    canSaveAnywhere: false,
    notebooks: [
      { id: notebook, title: "DA Assistant" },
      { id: inside, title: "DA Assistant / Work" }
    ],
    notebook,
    profile: "DA Assistant",
    notes: 0
  });
  expect(
    (await ask("connection", {}, profile({ [`note:${id}`]: "read" }))).data
  ).toMatchObject({ notes: 1, notebooks: [], notebook: undefined });
});

test("a note is saved whole: text, pictures, tags, in the notebook set", async () => {
  await loginFakeUser(db);
  const { data } = await ask("save_note", {
    title: "Backups",
    markdown: "# You\n\nLook:\n\n![Screenshot](shot-1)\n\n![Other](other)",
    pictures: [picture("shot-1")],
    tags: ["da-assistant"]
  });
  expect(data).toMatchObject({
    title: "Backups",
    notebooks: ["DA Assistant"],
    hasReplaced: false
  });
  const html = await body(data.id);
  expect(html).toMatch(/<h1>You<\/h1><p>Look:<\/p><img [^>]*data-hash="/);
  expect(html).not.toMatch("data:image");
  expect(await db.attachments.all.count()).toBe(1);
  expect(await tagsOf(data.id)).toEqual(["da-assistant"]);
  const [version] = await db.noteHistory.get(data.id).items();
  expect(toolOfSession(version.id)).toBe("da assistant");
  expect(hooks.used).toHaveBeenCalledWith("created", [
    expect.objectContaining({ id: data.id })
  ]);

  // the tag is there by now
  const second = await ask("save_note", {
    title: "Two",
    markdown: "x",
    tags: ["da-assistant"]
  });
  expect(await tagsOf(second.data.id)).toEqual(["da-assistant"]);
  expect(await db.tags.all.count()).toBe(1);
});

test("saved again, the note is replaced, and the earlier text is a version", async () => {
  const first = (await ask("save_note", { title: "Chat", markdown: "One" }))
    .data;
  const second = (
    await ask("save_note", {
      title: "Chat about two",
      markdown: "One\n\nTwo",
      replaces: first
    })
  ).data;
  expect(second).toMatchObject({
    id: first.id,
    hasReplaced: true,
    title: "Chat about two"
  });
  expect(second.version).not.toBe(first.version);
  expect(await body(first.id)).toBe("<p>One</p><p>Two</p>");
  expect(await db.noteHistory.get(first.id).count()).toBe(2);

  // its new name is the user's, and stays
  await db.notes.add({ id: first.id, title: "Mine" });
  const third = (
    await ask("save_note", {
      title: "Chat about three",
      markdown: "Three",
      replaces: second
    })
  ).data;
  expect(third).toMatchObject({
    id: first.id,
    hasReplaced: true,
    title: "Mine"
  });
  expect(await body(first.id)).toBe("<p>Three</p>");
});

test("a note isn't replaced once it is no longer as the app left it", async () => {
  const save = async (extra = {}) =>
    (await ask("save_note", { title: "Chat", markdown: "One", ...extra })).data;
  const replaces = async (saved: object, extra = {}) =>
    (await save({ replaces: saved, ...extra })).hasReplaced;

  const edited = await save();
  await new Promise((resolve) => setTimeout(resolve, 2));
  await db.notes.add({
    id: edited.id,
    content: { type: "tiptap", data: "<p>The user's</p>" }
  });
  expect(await replaces(edited)).toBe(false);
  expect(await body(edited.id)).toBe("<p>The user's</p>");

  const open = await save();
  hooks.isBusy.mockReturnValueOnce(true);
  expect(await replaces(open)).toBe(false);

  const readOnly = await save();
  await db.notes.readonly(true, readOnly.id);
  expect(await replaces(readOnly)).toBe(false);

  const deleted = await save();
  await db.notes.moveToTrash(deleted.id);
  expect(await replaces(deleted)).toBe(false);

  const moved = await save();
  await db.notes.removeFromNotebook(notebook, moved.id);
  expect(await replaces(moved)).toBe(false);

  const synced = await save();
  expect(await replaces(synced, { sync: false })).toBe(false);

  expect(await replaces({ id: "nope", version: "1.2" })).toBe(false);
  expect(await replaces({ id: synced.id })).toBe(false);
  expect(await replaces(synced)).toBe(true);
});

test("a note kept off sync is so from the start, with all that belongs to it", async () => {
  const { data } = await ask("save_note", {
    title: "Case",
    markdown: "Secret",
    sync: false
  });
  expect((await db.notes.note(data.id))?.localOnly).toBe(true);
  expect((await db.content.findByNoteId(data.id))?.localOnly).toBe(true);

  hooks.canTurnSyncOff.mockResolvedValue(false);
  const refused = await ask("save_note", {
    title: "Case 2",
    markdown: "Secret",
    sync: false
  });
  expect(refused.isError).toBe(true);
  expect(await db.notes.all.count()).toBe(1);
});

test("where it may save is up to the profile", async () => {
  const other = await db.notebooks.add({ title: "Private" });
  const save = (args = {}, p = profile()) =>
    ask("save_note", { title: "T", markdown: "x", ...args }, p);
  expect((await save({ notebook: other })).isError).toBe(true);
  expect((await save({ notebook: "Nope" })).isError).toBe(true);
  expect((await save({ notebook: "da assistant" })).isError).toBeFalsy();
  expect((await save({}, profile({}))).text).toMatch("not save to any");
  const two = profile({
    [`notebook:${notebook}`]: "write",
    [`notebook:${other}`]: "write"
  });
  // of several, the one with its name
  expect((await save({}, two)).data.notebooks).toEqual(["DA Assistant"]);
  expect((await ask("connection", {}, two)).data.notebook).toBe(notebook);
  await db.notebooks.add({ id: notebook, title: "Chats" });
  expect((await ask("connection", {}, two)).data.notebook).toBeUndefined();
  expect((await save({}, two)).text).toMatch("may save to several notebooks");
  await db.notebooks.add({ id: other, title: "da assistant" });
  expect((await save({}, two)).data.notebooks).toEqual(["da assistant"]);
  await db.notebooks.add({ id: other, title: "Private" });
  expect((await save({ notebook: other }, two)).data.notebooks).toEqual([
    "Private"
  ]);
  expect((await save({}, profile({}, "write"))).data.notebooks).toEqual([]);

  // the notebook is gone
  await db.notebooks.moveToTrash(notebook);
  expect((await save()).isError).toBe(true);
  expect((await save({ notebook })).isError).toBe(true);
});

test("asked first, a refusal saves nothing", async () => {
  hooks.approve.mockResolvedValue(false);
  const asking = profile(undefined, "none", true);
  const args = { title: "T", markdown: "x", tags: ["new"] };
  expect((await ask("save_note", args, asking)).isError).toBe(true);
  expect(await db.notes.all.count()).toBe(0);
  expect(await db.tags.all.count()).toBe(0);
});

test("pictures: only ones Notesnook can keep, and nothing is saved without them", async () => {
  const save = (pictures: unknown) =>
    ask("save_note", { title: "T", markdown: "![x](a)", pictures });
  expect((await save([picture("a")])).text).toMatch("signed in");
  await loginFakeUser(db);
  for (const wrong of [
    { ...picture("a"), mime: "image/svg+xml" },
    { ...picture("a"), data: 'AAAA" onerror="x' },
    { ...picture("a"), data: "" },
    { ...picture("a b") },
    null
  ])
    expect((await save([wrong])).isError).toBe(true);
  const large = { ...picture("a"), data: "A".repeat(14 * 1024 * 1024) };
  expect((await save([large])).text).toMatch("larger than 10 MB");
  hooks.prepare.mockRejectedValueOnce(new Error("broken"));
  await expect(save([picture("a")])).rejects.toThrow("broken");
  expect(await db.notes.all.count()).toBe(0);
  expect((await save([picture("a")])).isError).toBeFalsy();
});

test("pictures are kept before the notes are locked for saving, or not at all", async () => {
  await loginFakeUser(db);
  const save = (title: string) =>
    ask("save_note", {
      title,
      markdown: "![x](a)",
      pictures: [picture("a")]
    });
  const nothing = async () => {
    expect(await db.notes.all.count()).toBe(0);
    expect(await db.attachments.all.count()).toBe(0);
  };

  // the key may have to come from the server, with a token in the database
  const key = db.user.getAttachmentsKey.bind(db.user);
  const getKey = vi
    .spyOn(db.user, "getAttachmentsKey")
    .mockImplementation(async () => {
      await db.kv().read("token");
      return key();
    });
  vi.spyOn(db.fs(), "writeEncryptedBase64").mockRejectedValueOnce(
    new Error("disk full")
  );
  await expect(save("A")).rejects.toThrow("couldn't keep a picture");
  await nothing();

  vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("locked"));
  await expect(save("B")).rejects.toThrow("locked");
  await nothing();

  hooks.approve.mockImplementationOnce(async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 76_000);
    return true;
  });
  const asking = profile(undefined, "none", true);
  await expect(
    ask(
      "save_note",
      { title: "C", markdown: "![x](a)", pictures: [picture("a")] },
      asking
    )
  ).rejects.toThrow("too long");
  vi.mocked(Date.now).mockRestore();
  await nothing();

  expect((await save("D")).isError).toBeFalsy();
  expect(getKey).toHaveBeenCalled();
  expect(await db.attachments.all.count()).toBe(1);

  // one that a note has already stays
  vi.mocked(db.transaction).mockRejectedValueOnce(new Error("locked"));
  await expect(save("E")).rejects.toThrow("locked");
  expect(await db.attachments.all.count()).toBe(1);
});

test("several searches at once: the note that fits most of them comes first", async () => {
  const both = await add("Gateway", "The backup of the gateway runs at night.");
  const one = await add("Router", "The gateway is upstairs.");
  const hidden = await add("Secret", "backup gateway");
  await new Promise((resolve) => setTimeout(resolve, 2));
  const left = await add("Case", "backup gateway");
  await db.tags.add({ title: "local-only" });
  const tag = (await db.tags.find("local-only"))!;
  await db.relations.add(
    { type: "tag", id: tag.id },
    { type: "note", id: left }
  );
  const reads = profile({ [`note:${hidden}`]: "none" }, "read");
  const { data } = await ask(
    "find_notes",
    {
      queries: ["gateway", "backup night", "nothing"],
      exceptTags: ["Local-Only"]
    },
    reads
  );
  expect(data.notes.map((note: any) => note.id)).toEqual([both, one]);
  expect(data.notes[0]).toMatchObject({
    title: "Gateway",
    notebooks: [],
    tags: [],
    queries: [0, 1],
    markdown: "The backup of the gateway runs at night."
  });
  expect(data.total).toBe(2);
  expect(hooks.used.mock.calls[0][0]).toBe(
    'searched for "gateway", "backup night", "nothing"'
  );

  const cut = await ask(
    "find_notes",
    { queries: ["night"], characters: 100, limit: 1 },
    reads
  );
  expect(cut.data.notes[0].isCut).toBeUndefined();
  const latest = await ask("find_notes", { limit: 2 }, reads);
  expect(latest.data.notes.map((note: any) => note.id)).toEqual([left, one]);
  expect(
    (await ask("find_notes", { queries: ["gateway"] })).data.notes
  ).toEqual([]);
});

test("a note is opened only if the app may read it", async () => {
  const id = await add("Diary");
  expect((await ask("open_note", { id })).isError).toBe(true);
  expect(hooks.open).not.toHaveBeenCalled();
  await ask("open_note", { id }, profile({}, "read"));
  expect(hooks.open).toHaveBeenCalledWith(id);
});

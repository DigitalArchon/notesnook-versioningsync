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
import { isOnlyAddedTo } from "../../src/da/version-text.js";
import { isReceivedSession } from "../../src/da/received-versions.js";
import { CURRENT_DATABASE_VERSION } from "../../src/common.js";
import { KEY_VERSION } from "../../src/api/sync/types.js";
import { isCipher } from "../../src/utils/crypto.js";
import type Database from "../../src/api/index.js";

const HOUR = 3600 * 1000;
const p = (text: string) => `<p>${text}</p>`;

/** Gives the database items as sync would, through upstream's own merge. */
async function receive(
  db: Database,
  type: "note" | "content",
  ...items: Record<string, any>[]
) {
  const decrypt = vi
    .spyOn(db.storage(), "decryptMulti")
    .mockResolvedValueOnce(items.map((item) => JSON.stringify(item)));
  try {
    await db.syncer.sync.processChunk(
      {
        type,
        count: items.length,
        items: items.map((item) => ({
          id: item.id,
          v: CURRENT_DATABASE_VERSION
        })) as any
      },
      [{ version: KEY_VERSION.LEGACY, key: {} as any }],
      { type: "full" }
    );
  } finally {
    decrypt.mockRestore();
  }
}
const endFetch = (db: Database) =>
  (db.syncer.sync as any).receivedHistory.finish();

async function setup(enabled = true) {
  const db = await databaseTest();
  db.options.daFullerHistory = () => enabled;
  return db;
}

/** A note that came from another device, as the first sync leaves it. */
async function syncedNote(db: Database, text = "one", title = "Trip") {
  const id = await db.notes.add({
    title,
    content: { type: "tiptap", data: p(text) }
  });
  await db.sql().updateTable("content").set({ synced: true }).execute();
  await db.sql().updateTable("notes").set({ synced: true }).execute();
  const content = (await db.content.findByNoteId(id))!;
  return { id, content, note: (await db.notes.note(id))! };
}
const edit = (content: any, text: string, after = HOUR) => ({
  ...content,
  data: p(text),
  dateEdited: content.dateEdited + after,
  dateModified: content.dateModified + after
});
let sessions = 0;
/** Typed in this computer's editor, as a version of its own. */
const type = (db: Database, id: string, text: string) =>
  db.notes.add({
    id,
    sessionId: `typed${++sessions}`,
    content: { type: "tiptap", data: p(text) }
  });
async function versions(db: Database, noteId: string) {
  const sessions = await db.noteHistory
    .get(noteId)
    .items(undefined, { sortBy: "dateModified", sortDirection: "asc" });
  return Promise.all(
    sessions.map(async (session) => {
      const content = await db.noteHistory.content(session.id);
      // core gives a stored note's paragraphs IDs, which don't matter here
      const data =
        typeof content?.data === "string"
          ? content.data.replace(/ data-block-id="[^"]*"/g, "")
          : content?.data;
      return { ...session, ...content, data };
    })
  );
}

test("an edit made on another device becomes a version, as does what it replaced", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db);
  expect(await versions(db, id)).toHaveLength(0);

  const second = edit(content, "two");
  await receive(db, "content", second);
  await endFetch(db);

  const kept = await versions(db, id);
  expect(kept.map((v) => v.data)).toEqual([p("one"), p("two")]);
  expect(kept.every((v) => isReceivedSession(v.id))).toBe(true);
  expect(kept.map((v) => v.title)).toEqual(["Trip", "Trip"]);
  expect(kept[1].dateModified).toBe(second.dateEdited);
  expect((await db.content.findByNoteId(id))?.data).toContain(">two</p>");
});

test("off, nothing is kept", async () => {
  const db = await setup(false);
  const { id, content } = await syncedNote(db);
  await receive(db, "content", edit(content, "two"));
  await endFetch(db);
  expect(await versions(db, id)).toHaveLength(0);
});

test("two computers give the same received version the same ID", async () => {
  const ids = [];
  let first: any;
  for (let i = 0; i < 2; i++) {
    const db = await setup();
    if (!first) first = await syncedNote(db);
    else {
      await receive(db, "note", first.note);
      await receive(db, "content", first.content);
    }
    await receive(db, "content", edit(first.content, "two"));
    ids.push((await versions(db, first.id)).map((v) => v.id));
  }
  expect(ids[0]).toHaveLength(2);
  expect(ids[0]).toEqual(ids[1]);
});

test("receiving the same version again, or a whole library for the first time, adds nothing", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db);
  const second = edit(content, "two");
  await receive(db, "content", second);
  await receive(db, "content", second);
  expect(await versions(db, id)).toHaveLength(2);

  const fresh = await setup();
  await receive(fresh, "content", content);
  await endFetch(fresh);
  expect(await versions(fresh, id)).toHaveLength(0);
});

test("what was typed here isn't kept twice", async () => {
  const db = await setup();
  const { id } = await syncedNote(db);
  await db.notes.add({
    id,
    sessionId: "1",
    content: { type: "tiptap", data: p("typed here") }
  });
  await db.sql().updateTable("content").set({ synced: true }).execute();
  const content = (await db.content.findByNoteId(id))!;
  await receive(db, "content", edit(content, "from the phone"));

  const kept = await versions(db, id);
  expect(kept.map((v) => v.data)).toEqual([
    p("typed here"),
    p("from the phone")
  ]);
  expect(kept.map((v) => isReceivedSession(v.id))).toEqual([false, true]);
});

test("both sides of a conflict are kept", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db);
  await db.notes.add({
    id,
    sessionId: "1",
    content: { type: "tiptap", data: p("typed here") }
  });
  await receive(db, "content", edit(content, "from the phone"));

  expect((await db.content.findByNoteId(id))?.conflicted).toBeTruthy();
  const texts = (await versions(db, id)).map((v) => v.data);
  expect(texts).toContain(p("typed here"));
  expect(texts).toContain(p("from the phone"));
});

test("a new title is put with its version, whichever arrives first", async () => {
  for (const order of ["content first", "note first"]) {
    const db = await setup();
    const { id, content, note } = await syncedNote(db);
    const newNote = {
      ...note,
      title: "Trip north",
      dateModified: note.dateModified + HOUR
    };
    const newContent = edit(content, "two");
    if (order === "note first") await receive(db, "note", newNote);
    await receive(db, "content", newContent);
    if (order === "content first") await receive(db, "note", newNote);
    await endFetch(db);
    expect((await versions(db, id)).map((v) => v.title)).toEqual([
      "Trip",
      "Trip north"
    ]);
    expect((await db.notes.note(id))?.title).toBe("Trip north");
  }
});

test("a change of title alone is a version too", async () => {
  const db = await setup();
  const { id, note } = await syncedNote(db);
  await receive(db, "note", {
    ...note,
    title: "Trip north",
    dateModified: note.dateModified + HOUR
  });
  await endFetch(db);
  const kept = await versions(db, id);
  expect(kept.map((v) => [v.title, v.data])).toEqual([
    ["Trip north", p("one")]
  ]);
});

test("a note deleted for good on another device loses its history here", async () => {
  for (const enabled of [true, false]) {
    const db = await setup(enabled);
    const { id } = await syncedNote(db);
    const other = await syncedNote(db, "other note");
    for (const noteId of [id, other.id]) {
      await type(db, noteId, "typed here");
      await type(db, noteId, "and later");
    }
    await receive(db, "note", {
      ...(await db.notes.note(id))!,
      type: "trash",
      itemType: "note",
      deletedBy: "user",
      dateDeleted: Date.now() + HOUR,
      dateModified: Date.now() + HOUR
    });
    await endFetch(db);
    expect(await versions(db, id)).toHaveLength(2);
    await receive(db, "note", {
      id,
      deleted: true,
      dateModified: Date.now() + 2 * HOUR
    });
    await endFetch(db);
    expect(await versions(db, id)).toHaveLength(0);
    expect(await versions(db, other.id)).toHaveLength(2);
  }
});

// "Sync off" sends the same notice as a permanent deletion
test("a note whose sync is turned off elsewhere, and on again, keeps its history here", async () => {
  for (const enabled of [true, false]) {
    const db = await setup(enabled);
    const { id } = await syncedNote(db);
    await type(db, id, "typed here");
    await type(db, id, "and later");
    const note = (await db.notes.note(id))!;
    const content = (await db.content.findByNoteId(id))!;
    const gone = { deleted: true, dateModified: Date.now() + HOUR };
    await receive(db, "content", { id: content.id, ...gone });
    await receive(db, "note", { id, ...gone });
    await endFetch(db);
    expect(await db.notes.note(id)).toBeUndefined();

    const back = { dateModified: Date.now() + 2 * HOUR };
    await receive(db, "content", { ...content, ...back });
    await receive(db, "note", { ...note, ...back });
    await endFetch(db);
    const kept = await versions(db, id);
    expect(kept.map((v) => v.data)).toEqual([p("typed here"), p("and later")]);
    await db.noteHistory.restore(kept[0].id);
    expect((await db.content.findByNoteId(id))?.data).toContain("typed here");
  }
});

test("a note that comes back locked after its sync was off keeps no readable version", async () => {
  const db = await setup(false);
  const { id } = await syncedNote(db);
  await type(db, id, "a secret");
  const note = (await db.notes.note(id))!;
  const content = (await db.content.findByNoteId(id))!;
  const gone = { deleted: true, dateModified: Date.now() + HOUR };
  await receive(db, "content", { id: content.id, ...gone });
  await receive(db, "note", { id, ...gone });
  await endFetch(db);
  expect(await versions(db, id)).toHaveLength(1);

  const back = { dateModified: Date.now() + 2 * HOUR };
  const data = await db.storage().encrypt({ password: "vault" }, "{}");
  await receive(db, "content", { ...content, ...back, data, locked: true });
  await receive(db, "note", { ...note, ...back });
  await endFetch(db);
  expect(await versions(db, id)).toHaveLength(0);
});

test("a note locked on another device loses the versions typed here, whatever the switch says", async () => {
  for (const enabled of [true, false]) {
    const db = await setup(enabled);
    const { id } = await syncedNote(db, "secret");
    await type(db, id, "first secret");
    await type(db, id, "second secret");
    await db.sql().updateTable("content").set({ synced: true }).execute();
    expect(await versions(db, id)).toHaveLength(2);
    const content = await db.content.findByNoteId(id);
    const data = await db
      .storage()
      .encrypt({ password: "vault" }, JSON.stringify(p("second secret")));
    const locked = { ...edit(content, "", 2 * HOUR), data, locked: true };
    await receive(db, "content", locked);
    await endFetch(db);
    expect(await versions(db, id)).toHaveLength(0);
    const left = () => db.sql().selectFrom("sessioncontent").select("id");
    expect(await left().execute()).toHaveLength(0);
  }
});

test("a note locked on another device keeps no readable version here", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db, "secret");
  await receive(db, "content", edit(content, "more secret"));
  expect(await versions(db, id)).toHaveLength(2);

  const cipher = await db
    .storage()
    .encrypt({ password: "vault" }, JSON.stringify(p("more secret")));
  await receive(db, "content", {
    ...edit(content, "", 2 * HOUR),
    data: cipher,
    locked: true
  });
  await endFetch(db);
  expect(await versions(db, id)).toHaveLength(0);
  const left = await db
    .sql()
    .selectFrom("sessioncontent")
    .selectAll()
    .execute();
  expect(left).toHaveLength(0);

  // edits made to it while locked are kept, encrypted
  const next = await db
    .storage()
    .encrypt({ password: "vault" }, JSON.stringify(p("still secret")));
  await receive(db, "content", {
    ...edit(content, "", 3 * HOUR),
    data: next,
    locked: true
  });
  await endFetch(db);
  const kept = await versions(db, id);
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.every((v) => v.locked && isCipher(v.data))).toBe(true);
});

test("versions of a locked note open with the new vault password after a change", async () => {
  for (const enabled of [true, false]) {
    const db = await setup(enabled);
    const id = await db.notes.add({
      title: "Locked",
      content: { type: "tiptap", data: p("one") }
    });
    await db.vault.create("old password");
    await db.vault.add(id);
    await db.vault.save({
      id,
      sessionId: "1",
      content: { type: "tiptap", data: p("two") }
    });
    await db.vault.changePassword("old password", "new password");
    const [first] = await versions(db, id);
    await expect(
      db.vault.decryptContent(first as any, "new password")
    ).resolves.toMatchObject({ data: p("two") });
    await expect(
      db.vault.decryptContent(first as any, "old password")
    ).rejects.toThrow();
  }
});

test("no version is ever collected for Notesnook's server", async () => {
  const db = await setup();
  const { content } = await syncedNote(db);
  await receive(db, "content", edit(content, "two"));
  await endFetch(db);
  const rows = [
    ...(await db.sql().selectFrom("notehistory").selectAll().execute()),
    ...(await db.sql().selectFrom("sessioncontent").selectAll().execute())
  ];
  expect(rows).toHaveLength(4);
  expect(rows.every((row: any) => !!row.localOnly)).toBe(true);

  vi.spyOn(db.user, "getDataEncryptionKeys").mockResolvedValue([
    { version: KEY_VERSION.LEGACY, key: { password: "x" } }
  ] as any);
  for await (const chunk of db.syncer.sync.collector.collect(100, true))
    for (const item of chunk.items)
      expect(rows.map((row) => row.id)).not.toContain(item.id);
});

test("the plan's limit counts received versions", async () => {
  const db = await setup();
  db.options.maxNoteVersions = async () => 3;
  const { id, content } = await syncedNote(db);
  for (let i = 1; i <= 6; i++)
    await receive(db, "content", edit(content, `edit ${i}`, i * HOUR));
  await db.noteHistory.cleanup();
  expect((await versions(db, id)).map((v) => v.data)).toEqual(
    [4, 5, 6].map((i) => p(`edit ${i}`))
  );
});

test("a rejected tombstone cannot clear history", async () => {
  const db = await setup();
  const { id, content, note } = await syncedNote(db);
  await receive(db, "content", edit(content, "second"));
  await receive(db, "note", {
    id,
    deleted: true,
    dateModified: note.dateModified - 1
  });
  await endFetch(db);
  expect(await db.notes.note(id)).toBeDefined();
  expect(await versions(db, id)).toHaveLength(2);
});

test("a late lock keeps already imported locked edits and publishes no deletion", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db);
  await receive(db, "content", edit(content, "second"));
  const newer = await db
    .storage()
    .encrypt({ password: "vault" }, JSON.stringify(p("later")));
  await db.noteHistory.add("later", {
    noteId: id,
    type: "tiptap",
    locked: true,
    data: newer
  });
  const deleted = vi.fn();
  db.eventManager.subscribe("da:historyDeleted", deleted);
  await receive(db, "content", {
    ...edit(content, "", 2 * HOUR),
    locked: true,
    data: await db
      .storage()
      .encrypt({ password: "vault" }, JSON.stringify(p("locked")))
  });
  await endFetch(db);
  expect((await versions(db, id)).map((v) => v.data)).toEqual([newer]);
  expect(deleted).not.toHaveBeenCalled();
});

test("a rolled-back batch leaves no versions for the next fetch", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db);
  const transaction = db.transaction;
  const fail = vi.spyOn(db, "transaction").mockImplementationOnce((executor) =>
    transaction(async (tx) => {
      await executor(tx);
      throw new Error("rollback");
    })
  );
  await expect(
    receive(db, "content", edit(content, "discarded"))
  ).rejects.toThrow("rollback");
  fail.mockRestore();
  await receive(db, "content", edit(content, "kept", 2 * HOUR));
  await endFetch(db);
  expect((await versions(db, id)).map((v) => v.data)).toEqual([
    p("one"),
    p("kept")
  ]);
});

const MINUTE = 60 * 1000;

test("typing on another device gives a version for each five minutes, not for each pause", async () => {
  const db = await setup();
  db.options.maxNoteVersions = async () => 10;
  const { id, content } = await syncedNote(db);
  for (let i = 1; i <= 5; i++)
    await receive(db, "content", edit(content, `day ${i}`, i * 24 * HOUR));

  const start = Math.ceil(content.dateEdited / HOUR + 200) * HOUR;
  let text = "";
  for (let second = 0; second < 15 * 60; second += 10) {
    text += ` word${second}`;
    const after = start + second * 1000 - content.dateEdited;
    await receive(db, "content", edit(content, text, after));
  }
  await endFetch(db);
  await db.noteHistory.cleanup();

  const kept = await versions(db, id);
  expect(kept.map((v) => v.dateModified - start).slice(-3)).toEqual(
    [5, 10, 15].map((minutes) => minutes * MINUTE - 10 * 1000)
  );
  expect(kept.at(-1)?.data).toBe(p(text));
  // the older ones are still there
  expect(kept.slice(0, -3).map((v) => v.data)).toEqual([
    p("one"),
    ...[1, 2, 3, 4, 5].map((i) => p(`day ${i}`))
  ]);
});

test("within five minutes the newest text stays, whatever arrives last", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db);
  const start = Math.ceil(content.dateEdited / HOUR + 1) * HOUR;
  const at = (text: string, seconds: number) =>
    edit(content, text, start + seconds * 1000 - content.dateEdited);
  await receive(db, "content", at("first", 10));
  await receive(db, "content", at("second", 20));
  // as from another computer, which got a later one
  const session = (await db.noteHistory.get(id).items()).find(
    (v) => v.dateModified === start + 20 * 1000
  )!;
  await db.noteHistory.collection.put([
    { ...session, dateModified: start + 60 * 1000 }
  ]);
  await receive(db, "content", at("third", 30));
  expect((await versions(db, id)).map((v) => v.data)).toEqual([
    p("one"),
    p("second")
  ]);
});

test("a received version of a note unlocked again isn't marked as encrypted anew", async () => {
  const db = await setup();
  const { id, content } = await syncedNote(db);
  const start = Math.ceil(content.dateEdited / HOUR + 1) * HOUR;
  const after = start - content.dateEdited;
  await receive(db, "content", edit(content, "first", after));
  const { id: received } = (await versions(db, id)).at(-1)!;
  await db.kv().write("daHistoryRevisions", {
    [received]: { revision: 1, local: true },
    other: { revision: 2, local: false }
  });
  await receive(db, "content", edit(content, "second", after + 1000));
  expect(await db.kv().read("daHistoryRevisions")).toEqual({
    other: { revision: 2, local: false }
  });
});

test.each([
  ["", "a", true],
  ["<p>a</p>", "<p>a</p>", true],
  ["<p>one tw</p>", "<p>one two</p>", true],
  ["<p>one tw</p><p>end</p>", "<p>one two three</p><p>end</p>", true],
  ["<p>b</p>", "<p>a</p><p>b</p><p>c</p>", true],
  ['<p data-block-id="1">a</p>', '<p data-block-id="2">a b</p>', true],
  ["<p>one two</p>", "<p>one</p>", false],
  ["<p>yes</p>", "<p>no, never</p>", false],
  ["<p>o tw end</p>", "<p>one two end</p>", false],
  ["<p>not now</p>", "<p>now</p>", false],
  ["<p>b a</p>", "<p>a b</p>", false],
  ['<li class="checked">a</li>', "<li>a</li>", false],
  ['<img data-hash="1"><p>a</p>', "<p>a</p>", false],
  ["a b c", "", false]
])("%s became %s by additions only: %s", (before, after, expected) => {
  expect(isOnlyAddedTo(before, after)).toBe(expected);
});

test("comparing two long texts takes no noticeable time", () => {
  const text = (word: string) =>
    Array.from({ length: 50000 }, (_, i) => `${word}${i % 7}`).join(" ");
  const start = performance.now();
  expect(isOnlyAddedTo(text("a") + " x", text("a"))).toBe(false);
  expect(isOnlyAddedTo("x " + text("a"), text("a"))).toBe(false);
  expect(isOnlyAddedTo(text("a"), text("a") + " b")).toBe(true);
  expect(performance.now() - start).toBeLessThan(1500);
});

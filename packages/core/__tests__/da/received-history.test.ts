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
import { isReceivedSession } from "../../src/da/received-history.js";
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
  const db = await setup();
  const { id, content } = await syncedNote(db);
  const other = await syncedNote(db, "other note");
  await receive(db, "content", edit(content, "two"));
  await receive(db, "content", edit(other.content, "other, changed"));
  await receive(db, "note", {
    id,
    deleted: true,
    dateModified: Date.now() + 2 * HOUR
  });
  await endFetch(db);
  expect(await versions(db, id)).toHaveLength(0);
  expect(await versions(db, other.id)).toHaveLength(2);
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
    const opened = db.vault.decryptContent(first as any, "new password");
    // off, it is as upstream leaves it
    if (enabled)
      await expect(opened).resolves.toMatchObject({ data: p("two") });
    else await expect(opened).rejects.toThrow();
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

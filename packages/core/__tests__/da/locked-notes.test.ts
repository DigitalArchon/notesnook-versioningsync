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
import { filesOnlyInLockedNotes } from "../../src/da/locked-notes.js";
import { CURRENT_DATABASE_VERSION } from "../../src/common.js";
import { KEY_VERSION } from "../../src/api/sync/types.js";
import { isCipher } from "../../src/utils/crypto.js";
import type Database from "../../src/api/index.js";

const p = (text: string) => `<p>${text}</p>`;
let sessions = 0;
const type = (db: Database, id: string | undefined, text: string) =>
  db.notes.add({
    id,
    title: "Note",
    sessionId: `typed${++sessions}`,
    content: { type: "tiptap", data: p(text) }
  }) as Promise<string>;
const versions = async (db: Database, id: string) =>
  Promise.all(
    (await db.noteHistory.all(id).items()).map((v) =>
      db.noteHistory.content(v.id)
    )
  );

/** As sync would write it: this device is told of the lock, and nothing else. */
async function lockWithoutTidying(db: Database, id: string) {
  const content = (await db.content.findByNoteId(id))!;
  const data = await db
    .storage()
    .encrypt({ password: "vault" }, JSON.stringify(content.data));
  await db.content.collection.update([content.id], { data, locked: true });
}

test("readable versions of a locked note that came another way go too", async () => {
  const db = await databaseTest();
  const locked = await type(db, undefined, "secret");
  const open = await type(db, undefined, "nothing special");
  await type(db, locked, "more secret");
  await type(db, open, "nothing special either");
  await lockWithoutTidying(db, locked);
  // and one that is encrypted, which stays
  const { data } = (await db.content.findByNoteId(locked))!;
  await db.noteHistory.add("encrypted", {
    noteId: locked,
    data: data as any,
    type: "tiptap",
    locked: true
  });
  expect(await versions(db, locked)).toHaveLength(3);

  await db.noteHistory.cleanup();
  const left = await versions(db, locked);
  expect(left).toHaveLength(1);
  expect(isCipher(left[0]?.data)).toBe(true);
  expect(await versions(db, open)).toHaveLength(2);
});

test("files are held back only if every note they are in is locked", async () => {
  const db = await databaseTest();
  const [locked, alsoLocked, open, deleted, empty] = await Promise.all(
    ["a", "b", "c", "d", "e"].map((text) => type(db, undefined, text))
  );
  const file = async (name: string, ...noteIds: string[]) => {
    for (const id of noteIds)
      await db.relations.add(
        { type: "note", id },
        { type: "attachment", id: name }
      );
    return name;
  };
  await file("secret", locked);
  await file("in two locked ones", locked, alsoLocked);
  await file("shared", locked, open);
  await file("open", open);
  await file("also in a deleted one", locked, deleted);
  await file("in none");
  await file("taken out of the open one", locked, open);
  await file("in an empty note", empty);
  await db.relations.unlink(
    { type: "note", id: open },
    { type: "attachment", id: "taken out of the open one" }
  );
  await db.content.collection.softDelete([
    (await db.content.findByNoteId(empty))!.id
  ]);
  await db.vault.create("vault");
  await db.vault.add(locked);
  await db.vault.add(alsoLocked);
  await db.notes.collection.softDelete([deleted]);

  expect([...(await filesOnlyInLockedNotes(db))].sort()).toEqual([
    "also in a deleted one",
    "in two locked ones",
    "secret",
    "taken out of the open one"
  ]);
  await db.vault.remove(locked, "vault");
  expect([...(await filesOnlyInLockedNotes(db))]).toEqual([]);
});

test("a server that swaps two notes' texts, or sends one for another, changes neither", async () => {
  const db = await databaseTest();
  const ids = [
    await type(db, undefined, "one"),
    await type(db, undefined, "2")
  ];
  await db.sql().updateTable("content").set({ synced: true }).execute();
  const [one, two] = await Promise.all(
    ids.map(async (id) => (await db.content.findByNoteId(id))!)
  );
  const later = (content: typeof one, text: string) => ({
    ...content,
    data: p(text),
    dateEdited: content.dateEdited + 1000,
    dateModified: content.dateModified + 1000
  });
  const send = async (labels: string[], ...items: object[]) => {
    const decrypt = vi
      .spyOn(db.storage(), "decryptMulti")
      .mockResolvedValueOnce(items.map((item) => JSON.stringify(item)));
    await db.syncer.sync.processChunk(
      {
        type: "content",
        count: items.length,
        items: labels.map((id) => ({ id, v: CURRENT_DATABASE_VERSION })) as any
      },
      [{ version: KEY_VERSION.LEGACY, key: {} as any }],
      { type: "full" }
    );
    decrypt.mockRestore();
  };
  const text = async (id: string) =>
    String((await db.content.findByNoteId(id))?.data).replace(/<[^>]*>/g, "");

  // the label says the other note: what is inside, and encrypted, decides
  await send(
    [two.id, one.id],
    later(one, "one, later"),
    later(two, "2, later")
  );
  expect(await text(ids[0])).toBe("one, later");
  expect(await text(ids[1])).toBe("2, later");
  // only one is sent, under the other's name
  await send([two.id], later(later(one, ""), "one, under a wrong name"));
  expect(await text(ids[0])).toBe("one, later");
  expect(await text(ids[1])).toBe("2, later");
});

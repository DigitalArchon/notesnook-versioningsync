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
import { createTestDatabase } from "../utils/index.js";
import { VAULT_ERRORS } from "../../src/api/vault.js";
import type Database from "../../src/api/index.js";

const p = (text: string) => `<p>${text}</p>`;

async function vaultOf(...texts: string[]) {
  const db = createTestDatabase() as unknown as Database;
  await db.init();
  db.options.daFullerHistory = () => true;
  await db.vault.create("old");
  const ids: string[] = [];
  for (const text of texts) {
    const id = await db.notes.add({
      title: text,
      content: { type: "tiptap", data: p(text) }
    });
    await db.vault.add(id!);
    await save(db, id!, text, "1");
    ids.push(id!);
  }
  return { db, ids };
}
const save = (db: Database, id: string, text: string, sessionId: string) =>
  db.vault.save({ id, sessionId, content: { type: "tiptap", data: p(text) } });
const open = async (db: Database, id: string, password: string) =>
  (
    await db.vault.decryptContent(
      (await db.content.findByNoteId(id)) as any,
      password
    )
  ).data.replace(/ data-block-id="[^"]*"/g, "");
/** Fails once for the nth note that is encrypted with the new password. */
function failAt(db: Database, n: number) {
  const storage = db.storage();
  const { encrypt } = storage;
  let count = 0;
  return vi.spyOn(storage, "encrypt").mockImplementation((key, text) => {
    if (key.password === "new" && text.includes("<p>") && ++count === n)
      throw new Error("no room");
    return encrypt.call(storage, key, text);
  });
}

test("what is saved after the change is saved with the new password", async () => {
  const { db, ids } = await vaultOf("one");
  await db.vault.changePassword("old", "new");
  await save(db, ids[0], "edited", "2");
  expect(await open(db, ids[0], "new")).toBe(p("edited"));
  const id = await db.notes.add({
    title: "Another",
    content: { type: "tiptap", data: p("another") }
  });
  await db.vault.add(id!);
  expect(await open(db, id!, "new")).toBe(p("another"));
});

test("a change that fails half-way changes nothing, and can be tried again", async () => {
  const { db, ids } = await vaultOf("one", "two", "three");
  const fail = failAt(db, 4);
  await expect(db.vault.changePassword("old", "new")).rejects.toThrow();
  fail.mockRestore();
  for (const id of ids) await expect(open(db, id, "old")).resolves.toBeTruthy();
  await expect(db.vault.unlock("new")).rejects.toThrow();
  await expect(db.vault.unlock("old")).resolves.toBe(true);
  await db.vault.changePassword("old", "new");
  for (const id of ids) await expect(open(db, id, "new")).resolves.toBeTruthy();
  await expect(db.vault.unlock("old")).rejects.toThrow();
});

test("a vault left with both passwords by an earlier version is put right", async () => {
  const { db, ids } = await vaultOf("one", "two");
  await db.content.add({
    noteId: ids[0],
    type: "tiptap",
    data: await db
      .storage()
      .encrypt({ password: "new" }, JSON.stringify(p("one")))
  });
  await db.vault.changePassword("old", "new");
  expect(await open(db, ids[0], "new")).toBe(p("one"));
  expect(await open(db, ids[1], "new")).toBe(p("two"));
});

test("a note that opens with neither password stops the change", async () => {
  const { db, ids } = await vaultOf("one", "two");
  await db.content.add({
    noteId: ids[1],
    type: "tiptap",
    data: await db.storage().encrypt({ password: "other" }, "x")
  });
  await expect(db.vault.changePassword("old", "new")).rejects.toThrow(ids[1]);
  expect(await open(db, ids[0], "old")).toBe(p("one"));
  await expect(db.vault.unlock("old")).resolves.toBe(true);
});

test("an edit saved during the change isn't lost, and has the new password", async () => {
  const { db, ids } = await vaultOf("one", "two");
  const storage = db.storage();
  const { encrypt } = storage;
  let isEdited = false;
  const spy = vi
    .spyOn(storage, "encrypt")
    .mockImplementation(async (key, text) => {
      if (key.password === "new" && text.includes("two") && !isEdited) {
        isEdited = true;
        await save(db, ids[0], "edited meanwhile", "2");
      }
      return encrypt.call(storage, key, text);
    });
  await db.vault.changePassword("old", "new");
  spy.mockRestore();
  expect(isEdited).toBe(true);
  expect(await open(db, ids[0], "new")).toBe(p("edited meanwhile"));
});

test("a password changed on another device isn't used for saving any more", async () => {
  const { db, ids } = await vaultOf("one");
  const vault = (await db.vaults.default())!;
  const key = await db
    .storage()
    .encrypt({ password: "new" }, "svvaads1212#2123");
  await db.vaults.add({ id: vault.id, key });
  await expect(save(db, ids[0], "edited", "2")).rejects.toThrow(
    VAULT_ERRORS.vaultLocked
  );
  expect(db.vault.unlocked).toBe(false);
  expect(await open(db, ids[0], "old")).toBe(p("one"));
});

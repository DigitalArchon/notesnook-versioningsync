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

/** The vault's new password arrives from another device, with the notes. */
async function changedElsewhere(db: Database, id: string, text: string) {
  const { encrypt } = Object.getPrototypeOf(db.storage());
  const vault = (await db.vaults.default())!;
  const key = await encrypt.call(
    db.storage(),
    { password: "new" },
    "svvaads1212#2123"
  );
  await db.vaults.collection.put([{ ...vault, key, dateModified: Date.now() }]);
  const content = (await db.content.findByNoteId(id))!;
  const data = await encrypt.call(
    db.storage(),
    { password: "new" },
    JSON.stringify(p(text))
  );
  const date = { dateModified: Date.now(), dateEdited: Date.now() };
  await db.content.collection.put([{ ...content, ...date, data } as any]);
}
/** Runs something while the next text is being encrypted. */
function duringEncryption(db: Database, run: () => Promise<void>) {
  const storage = db.storage();
  const { encrypt } = storage;
  const spy = vi
    .spyOn(storage, "encrypt")
    .mockImplementationOnce(async (key, text) => {
      const data = await encrypt.call(storage, key, text);
      spy.mockRestore();
      await run();
      return data;
    });
}

test("an edit is never saved with a password changed on another device just then", async () => {
  const { db, ids } = await vaultOf("one");
  duringEncryption(db, () => changedElsewhere(db, ids[0], "one"));
  await expect(save(db, ids[0], "typed", "2")).rejects.toThrow(
    VAULT_ERRORS.vaultLocked
  );
  expect(db.vault.unlocked).toBe(false);
  expect(await open(db, ids[0], "new")).toBe(p("one"));

  // what was typed is there once the vault is open again
  expect(db.vault.hasKeptEdit(ids[0])).toBe(true);
  await expect(db.vault.unlock("old")).rejects.toThrow();
  const note = await db.vault.open(ids[0], "new");
  expect(note?.content?.data).toContain("typed");
  expect(await open(db, ids[0], "new")).toBe(p("typed"));
  expect(db.vault.hasKeptEdit(ids[0])).toBe(false);
});

test("an edit that had to wait becomes a version if the note was edited elsewhere since", async () => {
  const { db, ids } = await vaultOf("one");
  duringEncryption(db, () => changedElsewhere(db, ids[0], "one"));
  await expect(save(db, ids[0], "typed", "2")).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await changedElsewhere(db, ids[0], "edited on the phone");
  await db.vault.unlock("new");
  expect(await open(db, ids[0], "new")).toBe(p("edited on the phone"));
  const versions = await db.noteHistory.get(ids[0]).items();
  const texts = await Promise.all(
    versions.map(async ({ id }) =>
      db.vault
        .decryptContent((await db.noteHistory.content(id)) as any, "new")
        .then((content) => content.data)
        .catch(() => "")
    )
  );
  expect(texts).toContain(p("typed"));
});

test("a note isn't locked with a password changed on another device just then", async () => {
  const { db, ids } = await vaultOf("one");
  const id = (await db.notes.add({
    title: "Another",
    content: { type: "tiptap", data: p("another") }
  }))!;
  duringEncryption(db, () => changedElsewhere(db, ids[0], "one"));
  await expect(db.vault.add(id)).rejects.toThrow(VAULT_ERRORS.vaultLocked);
  expect((await db.content.findByNoteId(id))?.locked).toBeFalsy();
  await db.vault.unlock("new");
  await db.vault.add(id);
  expect(await open(db, id, "new")).toBe(p("another"));
});

test("versions that arrive during the change get the new password too", async () => {
  const { db, ids } = await vaultOf("one", "two");
  const storage = db.storage();
  const { encrypt } = storage;
  const version = (id: string) =>
    db.noteHistory.content(id).then((content) => content as any);
  let arrived = "";
  const spy = vi
    .spyOn(storage, "encrypt")
    .mockImplementation(async (key, text) => {
      const data = await encrypt.call(storage, key, text);
      if (key.password === "new" && text.includes("two") && !arrived) {
        arrived = `${ids[0]}_from-computerb-1`;
        const old = JSON.stringify(p("arrived"));
        await db.noteHistory.add("from-computerb-1", {
          noteId: ids[0],
          type: "tiptap",
          data: await encrypt.call(storage, { password: "old" }, old),
          locked: true
        });
      }
      return data;
    });
  await db.vault.changePassword("old", "new");
  spy.mockRestore();
  expect(arrived).toBeTruthy();
  await expect(
    db.vault.decryptContent(await version(arrived), "new")
  ).resolves.toMatchObject({ data: p("arrived") });
});

test("a locked note that is in no vault, and versions of one unlocked for good, get the new password too", async () => {
  const { db, ids } = await vaultOf("stray", "unlocked");
  const vault = (await db.vaults.default())!;
  await db.relations.unlink(vault, { id: ids[0], type: "note" });
  await db.vault.remove(ids[1], "old");
  await db.vault.changePassword("old", "new");
  expect(await open(db, ids[0], "new")).toBe(p("stray"));
  expect(await db.relations.from(vault, "note").has(ids[0])).toBe(true);
  expect((await db.content.findByNoteId(ids[1]))?.locked).toBeFalsy();
  const locked = (await db.noteHistory.get(ids[1]).items()).filter(
    (version) => version.locked
  );
  expect(locked.length).toBeGreaterThan(0);
  for (const { id } of locked)
    await expect(
      db.vault.decryptContent((await db.noteHistory.content(id)) as any, "new")
    ).resolves.toMatchObject({ data: expect.stringContaining("unlocked") });
});

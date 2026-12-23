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
  await keyArrives(db);
  await textArrives(db, id, text);
}
async function keyArrives(db: Database) {
  const { encrypt } = Object.getPrototypeOf(db.storage());
  const vault = (await db.vaults.default())!;
  const key = await encrypt.call(
    db.storage(),
    { password: "new" },
    "svvaads1212#2123"
  );
  await db.vaults.collection.put([{ ...vault, key, dateModified: Date.now() }]);
}
async function textArrives(db: Database, id: string, text: string) {
  const { encrypt } = Object.getPrototypeOf(db.storage());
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
  expect(await versions(db, ids[0])).toContain(p("typed"));
});
/** The texts of the versions that open with the new password. */
const versions = async (db: Database, id: string) =>
  Promise.all(
    (await db.noteHistory.get(id).items()).map(async ({ id }) =>
      db.vault
        .decryptContent((await db.noteHistory.content(id)) as any, "new")
        .then((content) => content.data)
        .catch(() => "")
    )
  );
const moment = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a text with the new password isn't overwritten before the vault has that too", async () => {
  const { db, ids } = await vaultOf("one");
  await moment();
  await textArrives(db, ids[0], "one");
  await moment();
  // the vault still opens with the old one: sync brings it last
  await expect(save(db, ids[0], "typed", "2")).rejects.toThrow(
    VAULT_ERRORS.otherPassword
  );
  await db.vault.unlock("old");
  expect(await open(db, ids[0], "new")).toBe(p("one"));
  expect(db.vault.hasKeptEdit(ids[0])).toBe(true);

  await keyArrives(db);
  await expect(db.vault.unlock("old")).rejects.toThrow();
  await db.vault.unlock("new");
  expect(await open(db, ids[0], "new")).toBe(p("typed"));
  expect(db.vault.hasKeptEdit(ids[0])).toBe(false);
});

test("an edit is saved with the new password if the vault is unlocked with that during it", async () => {
  const { db, ids } = await vaultOf("one", "two");
  duringEncryption(db, async () => {
    await changedElsewhere(db, ids[0], "one");
    await textArrives(db, ids[1], "two");
    await db.vault.unlock("new");
  });
  await save(db, ids[1], "typed", "2");
  expect(await open(db, ids[1], "new")).toBe(p("typed"));
  expect(db.vault.unlocked).toBe(true);
});

test("taking a note out of the vault takes the edit that waits along", async () => {
  const { db, ids } = await vaultOf("one", "two");
  await db.vault.lock();
  for (const id of ids)
    await expect(save(db, id, "typed", "2")).rejects.toThrow();
  await moment();
  await db.vault.remove(ids[0], "old");
  expect(await db.content.findByNoteId(ids[0])).toMatchObject({
    locked: false,
    data: expect.stringContaining("typed")
  });
  expect(db.vault.hasKeptEdit(ids[0])).toBe(false);
  // the vault stays locked, and what was typed in the other note waits on
  expect(db.vault.unlocked).toBe(false);
  expect(db.vault.hasKeptEdit(ids[1])).toBe(true);
});

test.each([true, false])(
  "what an edit that waited replaces is a version then (fuller history: %s)",
  async (fuller) => {
    const { db, ids } = await vaultOf("one");
    db.options.daFullerHistory = () => fuller;
    await moment();
    await changedElsewhere(db, ids[0], "edited on the phone");
    await moment();
    await expect(save(db, ids[0], "typed", "2")).rejects.toThrow();
    await db.vault.unlock("new");
    expect(await open(db, ids[0], "new")).toBe(p("typed"));
    expect(await versions(db, ids[0])).toContain(p("edited on the phone"));
  }
);

test("edits of two sessions that had to wait are both there", async () => {
  const { db, ids } = await vaultOf("one");
  await moment();
  await db.vault.lock();
  for (const [text, session] of [
    ["first", "2"],
    ["first, and more", "2"],
    ["second", "3"]
  ]) {
    await expect(save(db, ids[0], text, session)).rejects.toThrow();
    await moment();
  }
  await db.vault.unlock("old");
  expect(await open(db, ids[0], "old")).toBe(p("second"));
  await db.vault.changePassword("old", "new");
  const texts = await versions(db, ids[0]);
  expect(texts).toContain(p("first, and more"));
  expect(texts).not.toContain(p("first"));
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

/** What sync does when it brings the vault: the key first, then this. */
async function vaultArrives(db: Database) {
  await keyArrives(db);
  await db.vault.vaultMerged();
}
const versionsByPassword = async (db: Database, id: string) =>
  Promise.all(
    (await db.noteHistory.get(id).items()).map(async (version) => {
      const { data } = (await db.noteHistory.content(version.id))! as any;
      for (const password of ["new", "old"]) {
        const text = await db
          .storage()
          .decrypt({ password }, data)
          .catch(() => undefined);
        if (text) return `${password}: ${JSON.parse(text)}`;
      }
    })
  );

test("a text saved just before the vault's new password arrives gets that one", async () => {
  const { db, ids } = await vaultOf("one", "two", "three");
  await save(db, ids[0], "typed just before", "2");
  await save(db, ids[1], "in another note", "2");
  await textArrives(db, ids[2], "from elsewhere");
  await vaultArrives(db);
  expect(db.vault.unlocked).toBe(false);
  const opened = await db.vault.open(ids[0], "new");
  expect(opened?.content?.data).toContain("typed just before");
  expect(await open(db, ids[0], "new")).toBe(p("typed just before"));
  expect(await open(db, ids[1], "new")).toBe(p("in another note"));
  expect(await open(db, ids[2], "new")).toBe(p("from elsewhere"));
  expect(db.vault.hasKeptEdit()).toBe(false);
  // no version of it is left that needs the old one
  const all = (await versionsByPassword(db, ids[0])).filter((version) =>
    version?.includes("typed")
  );
  expect(all.length).toBeGreaterThan(0);
  expect(all.filter((version) => version!.startsWith("old"))).toEqual([]);
});

test("what is typed as the vault locks for its new password comes last", async () => {
  const { db, ids } = await vaultOf("one");
  await save(db, ids[0], "typed", "2");
  await vaultArrives(db);
  await expect(save(db, ids[0], "typed and more", "2")).rejects.toThrow(
    VAULT_ERRORS.vaultLocked
  );
  await db.vault.unlock("new");
  expect(await open(db, ids[0], "new")).toBe(p("typed and more"));
});

test("a vault that comes back with the same password stays open", async () => {
  const { db } = await vaultOf("one");
  const vault = (await db.vaults.default())!;
  const key = await db
    .storage()
    .encrypt({ password: "old" }, "svvaads1212#2123");
  await db.vaults.collection.put([{ ...vault, key }]);
  await db.vault.vaultMerged();
  expect(db.vault.unlocked).toBe(true);
});

test.each([true, false])(
  "a note left with an earlier password says so, and gets the vault's when opened with that (%s)",
  async (isUnlocked) => {
    const { db, ids } = await vaultOf("one");
    await db.vault.lock();
    await vaultArrives(db);
    await expect(db.vault.open(ids[0], "neither")).rejects.not.toThrow(
      VAULT_ERRORS.otherPassword
    );
    await expect(db.vault.open(ids[0], "new")).rejects.toThrow(
      VAULT_ERRORS.otherPassword
    );
    if (!isUnlocked) await db.vault.lock();
    const opened = await db.vault.open(ids[0], "old");
    expect(opened?.content?.data).toContain("one");
    if (!isUnlocked) {
      expect(await open(db, ids[0], "old")).toBe(p("one"));
      await db.vault.unlock("new");
    }
    expect(await open(db, ids[0], "new")).toBe(p("one"));
    expect(db.vault.hasKeptEdit()).toBe(false);
  }
);

test("an edit that waits is saved when the vault is gone and its notes are open to all", async () => {
  const { db, ids } = await vaultOf("one", "two");
  await db.vault.lock();
  for (const id of ids)
    await expect(save(db, id, "typed", "2")).rejects.toThrow();
  const content = (await db.content.findByNoteId(ids[0]))! as any;
  await db.content.collection.put([
    { ...content, locked: false, data: p("one"), dateEdited: 1 }
  ]);
  await db.vaults.remove((await db.vaults.default())!.id);
  await db.vault.vaultMerged();
  expect((await db.content.findByNoteId(ids[0]))?.data).toContain("typed");
  // never in the open, though, while the note itself is locked
  expect(db.vault.hasKeptEdit(ids[0])).toBe(false);
  expect(db.vault.hasKeptEdit(ids[1])).toBe(true);
  expect((await db.content.findByNoteId(ids[1]))?.locked).toBe(true);
});

test("an edit is kept when its note arrived locked before the vault it is in", async () => {
  const { db, ids } = await vaultOf("one");
  await db.vault.lock();
  const vault = (await db.vaults.default())!;
  await db.vaults.collection.delete([vault.id]);
  await expect(save(db, ids[0], "typed", "2")).rejects.toThrow(
    VAULT_ERRORS.noVault
  );
  expect(db.vault.hasKeptEdit(ids[0])).toBe(true);

  await db.vaults.collection.put([vault as any]);
  await db.vault.unlock("old");
  await vi.waitFor(async () =>
    expect(await open(db, ids[0], "old")).toBe(p("typed"))
  );
});

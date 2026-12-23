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

import { test, expect, vi } from "vitest";
import {
  computers,
  Computer,
  NOTE,
  OTHER,
  p,
  type,
  ids,
  pass,
  MINUTE,
  SECOND,
  receive,
  arrive,
  received,
  send,
  runAll,
  onPhone,
  look,
  useClock
} from "./computers.js";
useClock();

// Inspect the input to ordinary sync without using a connection.
async function collect({ db }: Computer) {
  const out: { type?: string; data?: string; id: string; deleted?: boolean }[] =
    [];
  const stub = vi
    .spyOn(db.storage(), "encryptMulti")
    .mockImplementation(async (_, items) =>
      items.map((s) => {
        out.push(JSON.parse(s as string));
        return {} as never;
      })
    );
  try {
    for await (const chunk of db.syncer.sync.collector.collect(100))
      expect(chunk.count).toBeGreaterThan(0);
  } finally {
    stub.mockRestore();
  }
  return out;
}

test("the first body after Sync off inherits the parent setting, including on old rows", async () => {
  const {
    all: [a]
  } = await computers(1);
  const { db } = a;
  await db.notes.add({ id: NOTE, title: "header", sessionId: "s1" });
  await db.notes.localOnly(true, NOTE);
  pass(MINUTE);
  await db.notes.add({
    id: NOTE,
    content: { type: "tiptap", data: p("local body") },
    sessionId: "s2"
  });
  const content = await db.content.findByNoteId(NOTE);
  expect(content?.localOnly).toBe(true);
  await db.content.collection.update([content!.id], { localOnly: false });
  expect((await collect(a)).filter((i) => i.id === content!.id)).toMatchObject([
    { deleted: true }
  ]);
  pass(SECOND);
  await db.notes.localOnly(false, NOTE);
  expect((await collect(a)).find((i) => i.id === content!.id)?.data).toContain(
    "local body"
  );
});

test("only files referenced by a syncable note enter uploads, checked again when sending", async () => {
  const {
    all: [a]
  } = await computers(1);
  const { db } = a;
  await db.notes.add({ id: NOTE, title: "header", localOnly: true });
  const file = {
    id: OTHER,
    type: "attachment" as const,
    hash: "fixturehash",
    filename: "fixture.png",
    dateModified: Date.now(),
    dateCreated: Date.now(),
    mimeType: "image/png",
    chunkSize: 1024,
    size: 123
  };
  await db.attachments.collection.upsert(file as any);
  const queue = vi.spyOn(db.fs(), "queueUploads").mockResolvedValue(undefined);
  await db.syncer.sync.uploadAttachments();
  expect(queue.mock.calls.at(-1)?.[0]).toHaveLength(0);
  await db.relations.add({ id: NOTE, type: "note" }, file);
  await db.syncer.sync.uploadAttachments();
  expect(queue.mock.calls.at(-1)?.[0]).toHaveLength(0);
  expect((await collect(a)).some((item) => item.type === "relation")).toBe(
    false
  );
  const other = await db.notes.add({ title: "shared" });
  await db.relations.add({ id: other, type: "note" }, file);
  await db.syncer.sync.uploadAttachments();
  const [queued, , allowed] = queue.mock.calls.at(-1)!;
  expect(queued.map((f) => f.filename)).toEqual([file.hash]);
  expect(await allowed!(file.hash)).toBe(true);
  await db.notes.localOnly(true, other);
  expect(await allowed!(file.hash)).toBe(false);
  await db.notes.localOnly(false, NOTE);
  expect((await collect(a)).some((item) => item.type === "relation")).toBe(
    true
  );
});

test("a merged vault password change locks the open vault immediately", async () => {
  const {
    all: [a, b]
  } = await computers(2);
  await a.db.vault.create("prior");
  const v = await a.db.vaults.default();
  pass(MINUTE);
  await b.db.vault.create("current");
  const newVault = await b.db.vaults.default();
  await receive(a, "vault" as any, {
    ...v,
    key: newVault!.key,
    dateModified: Date.now()
  });
  expect(a.db.vault.unlocked).toBe(false);
});

test("an edit held while the note is in Trash is saved after restore", async () => {
  const {
    all: [a]
  } = await computers(1);
  const { db } = a;
  await type(a, "1", "before");
  await db.vault.create("test");
  await db.vault.add(NOTE);
  await db.vault.lock();
  pass(MINUTE);
  await expect(
    db.vault.save({
      id: NOTE,
      sessionId: "draft",
      content: { type: "tiptap", data: p("draft") }
    })
  ).rejects.toThrow("ERR_VAULT_LOCKED");
  await db.trash.add("note", [NOTE]);
  await db.vault.unlock("test");
  expect(db.vault.hasKeptEdit(NOTE)).toBe(true);
  await db.trash.restore(NOTE);
  expect(db.vault.hasKeptEdit(NOTE)).toBe(false);
  expect((await db.vault.open(NOTE, "test"))?.content?.data).toContain("draft");
});

test("locking cannot replace an edit made during encryption or clear its history", async () => {
  const {
    all: [a]
  } = await computers(1);
  await type(a, "1", "before");
  await a.db.vault.create("password");
  const storage = a.db.storage();
  const original = storage.encrypt.bind(storage);
  const spy = vi
    .spyOn(storage, "encrypt")
    .mockImplementationOnce(async (key, data) => {
      const result = await original(key, data);
      spy.mockRestore();
      pass(SECOND);
      await type(a, "2", "newer text");
      return result;
    });
  await expect(a.db.vault.add(NOTE)).rejects.toThrow("changed");
  expect((await a.db.content.findByNoteId(NOTE))?.data).toContain("newer text");
  expect(await ids(a)).toHaveLength(2);
});

test("removing a note from the vault stops if a newer edit was saved", async () => {
  const {
    all: [a]
  } = await computers(1);
  const vault = a.db.vault;
  await type(a, "1", "before");
  await vault.create("password");
  await vault.add(NOTE);
  const original = vault.decryptContent.bind(vault);
  const spy = vi
    .spyOn(vault, "decryptContent")
    .mockImplementationOnce(async (item, password) => {
      const result = await original(item, password);
      spy.mockRestore();
      pass(SECOND);
      await vault.save({
        id: NOTE,
        sessionId: "next",
        content: { data: p("newer text"), type: "tiptap" }
      });
      return result;
    });
  await expect(vault.remove(NOTE, "password")).rejects.toThrow("changed");
  expect((await a.db.content.findByNoteId(NOTE))?.locked).toBe(true);
  expect((await vault.open(NOTE, "password"))?.content?.data).toContain(
    "newer text"
  );
});

test("restore takes the displayed text even when the version changed in the same millisecond", async () => {
  const {
    all: [a]
  } = await computers(1);
  await type(a, "1", "before", 0);
  const shown = await look(a, NOTE + "_1");
  await type(a, "1", "after", 0);
  pass(SECOND);
  await a.db.noteHistory.restore(NOTE + "_1", shown);
  expect((await a.db.content.findByNoteId(NOTE))?.data).toContain("before");
});

test("switching sync off during collection invalidates the prepared body", async () => {
  const {
    all: [a]
  } = await computers(1);
  const { db } = a;
  await type(a, "1", "pending body");
  vi.spyOn(db.storage(), "encryptMulti").mockImplementation(
    async (_, items) => {
      if (items.some((s) => String(s).includes("pending body"))) {
        pass(SECOND);
        await db.notes.localOnly(true, NOTE);
      }
      return items.map(() => ({} as never));
    }
  );
  for await (const chunk of db.syncer.sync.collector.collect(100))
    expect(chunk.type).not.toBe("content");
  expect(await db.syncer.sync.collector.hasUnsyncedChanges()).toBe(true);
});

test("cancel while waiting for attachments sends no new batch", async () => {
  const {
    all: [a]
  } = await computers(1);
  await type(a, "1", "pending");
  const sync = a.db.syncer.sync;
  vi.spyOn(sync, "uploadAttachments").mockImplementationOnce(() =>
    sync.cancel()
  );
  const collect = vi.spyOn(sync.collector, "collect");
  expect(await sync.send("device")).toBe(false);
  expect(collect).not.toHaveBeenCalled();
});

test("a late phone title refreshes the panel and restore keeps the title in the open comparison", async () => {
  const {
    all: [a, b]
  } = await computers(2);
  await type(a, "0", "base", 10 * MINUTE);
  const base = await send(a);
  await arrive(b, base);
  await runAll(a, b);
  const edit = onPhone(base, { text: "new text", title: "New title" });
  await receive(b, "content", { ...edit.content, synced: undefined });
  const id = (await received(b)).at(-1)!;
  const shown = await look(b, id);
  await arrive(a, edit);
  await a.sync.run();
  expect((await b.sync.run())?.received).toBeGreaterThan(0);
  expect((await look(b, id)).title).toBe("New title");
  await b.db.noteHistory.restore(id, shown);
  expect((await b.db.notes.note(NOTE))?.title).toBe(shown.title);
});

test("a sync that is stopped midway doesn't count as done", async () => {
  const {
    all: [{ db }]
  } = await computers(1);
  const sync = db.syncer.sync;
  vi.spyOn(sync.autoSync, "start").mockResolvedValue(undefined);
  const start = vi.spyOn(sync, "start").mockResolvedValueOnce(undefined);
  expect(await db.syncer.start({ type: "full" })).toBe(true);
  start.mockImplementationOnce(() => sync.cancel());
  expect(await db.syncer.start({ type: "full" })).toBe(false);
});

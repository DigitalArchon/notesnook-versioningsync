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
import { createTestDatabase, delay } from "../utils/index.js";
import { HistorySync, HistoryTransport } from "../../src/da/history-sync.js";
import {
  accountFolder,
  derivePackKey,
  openPack
} from "../../src/da/history-pack.js";
import { CURRENT_DATABASE_VERSION } from "../../src/common.js";
import { makeSessionContentId } from "../../src/utils/id.js";
import { KEY_VERSION } from "../../src/api/sync/types.js";
import type Database from "../../src/api/index.js";

const USER = { id: "user-1", email: "someone@example.com" };
const KEY = {
  key: "bm90IGEgcmVhbCBrZXksIG9ubHkgZm9yIHRlc3Rz",
  salt: "c2FsdA=="
};
const p = (text: string) => `<p>${text}</p>`;

/** A folder kept the same on every computer, as DA Drive or Syncthing would. */
class Folder {
  files = new Map<string, Uint8Array>();
  removed: string[] = [];
  for(device: string): HistoryTransport {
    return {
      list: async (account) =>
        [...this.files.keys()]
          .map((path) => path.split("/"))
          .filter(([a]) => a === account)
          .map(([, device, name]) => ({ device, name })),
      read: async (account, from, name) => {
        const file = this.files.get(`${account}/${from}/${name}`);
        if (!file) throw new Error("ENOENT");
        return file;
      },
      write: async (account, name, bytes) => {
        this.files.set(`${account}/${device}/${name}`, bytes);
      },
      remove: async (account, name) => {
        this.removed.push(name);
        this.files.delete(`${account}/${device}/${name}`);
      }
    };
  }
  of = (device: string) =>
    [...this.files.keys()].filter((path) => path.split("/")[1] === device);
}

async function computer(
  folder: Folder,
  id: string,
  options: {
    key?: { key: string; salt: string };
    user?: any;
    name?: string;
  } = {}
) {
  const db = createTestDatabase() as unknown as Database;
  await db.init();
  vi.spyOn(db.user, "getUser").mockResolvedValue((options.user || USER) as any);
  const keys = vi
    .spyOn(db.user, "getDataEncryptionKeys")
    .mockResolvedValue([
      { version: KEY_VERSION.DEK, key: options.key || KEY }
    ] as any);
  const sync = new HistorySync(db, folder.for(id), {
    id,
    name: options.name || id
  });
  return { db, sync, id, keys };
}
type Computer = Awaited<ReturnType<typeof computer>>;

async function write(
  { db }: Computer,
  noteId: string,
  sessionId: string,
  text: string,
  title = "Trip"
) {
  await db.notes.add({
    id: noteId,
    title,
    sessionId,
    content: { type: "tiptap", data: p(text) }
  });
  await delay(3); // versions are ordered by time
}
async function texts({ db }: Computer, noteId: string) {
  const sessions = await db.noteHistory
    .get(noteId)
    .items(undefined, { sortBy: "dateModified", sortDirection: "asc" });
  return Promise.all(
    sessions.map(async (s) =>
      String((await db.noteHistory.content(s.id))?.data).replace(/<[^>]*>/g, "")
    )
  );
}
/** What ordinary sync brings: the changed items, through the real merge. */
async function receive(
  { db }: Computer,
  type: "note" | "content",
  ...items: any[]
) {
  const decrypt = vi
    .spyOn(db.storage(), "decryptMulti")
    .mockResolvedValueOnce(items.map((item) => JSON.stringify(item)));
  await db.syncer.sync.processChunk(
    {
      type,
      count: items.length,
      items: items.map(({ id }) => ({
        id,
        v: CURRENT_DATABASE_VERSION
      })) as any
    },
    [{ version: KEY_VERSION.LEGACY, key: {} as any }],
    { type: "full" }
  );
  decrypt.mockRestore();
  await (db.syncer.sync as any).receivedHistory.finish();
}
/** A note as another computer gets it: deleted, if it is local-only here. */
async function sendNote(from: Computer, to: Computer, id: string) {
  const note = (await from.db.notes.collection.records([id]))[id] as any;
  const { dateModified } = note;
  await receive(
    to,
    "note",
    note.localOnly ? { id, deleted: true, dateModified } : { ...note }
  );
}
/** All versions in the folder: whose pack they are in, and what is in them. */
async function inFolder(folder: Folder) {
  const account = await accountFolder(USER.id);
  const key = await derivePackKey(KEY as any);
  const packs = await Promise.all(
    [...folder.files].map(async ([path, bytes]) => {
      const [, device, name] = path.split("/");
      const pack = await openPack(bytes, name, device, account, [key]);
      return pack.versions.map((version) => ({ ...version, device }));
    })
  );
  return packs.flat();
}
const runAll = async (...computers: Computer[]) => {
  for (let round = 0; round < 2; round++)
    for (const c of computers) await c.sync.run();
};
const NOTE = "6b2aaa23f61b0dca8d9d3ed3";
const OTHER = "6b2aaa23f61b0dca8d9d3ed4";

test("versions made on each computer reach the others, once", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  const c = await computer(folder, "computerc");
  await write(a, NOTE, "100", "from a");
  await write(b, NOTE, "100", "from b"); // the same moment, on another computer
  await write(a, NOTE, "200", "a again");
  await runAll(a, b, c);

  for (const x of [a, b, c])
    expect((await texts(x, NOTE)).sort()).toEqual([
      "a again",
      "from a",
      "from b"
    ]);
  const [first, second] = [await a.sync.run(), await a.sync.run()];
  expect(first).toMatchObject({ received: 0, sent: 0, waiting: 0 });
  expect(second).toMatchObject({ received: 0, sent: 0, waiting: 0 });
  // a computer with nothing to say writes nothing
  expect(first?.devices.map((d) => d.id)).toEqual(["computerb"]);
});

test("a version still being written is updated, not doubled", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await runAll(a, b);
  await write(a, NOTE, "100", "one two");
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["one two"]);
});

test("computers that were never on together still catch up", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await a.sync.run();
  await write(a, NOTE, "200", "two");
  await a.sync.run();
  await b.sync.run();
  await write(b, NOTE, "300", "three");
  await b.sync.run();
  await a.sync.run();
  expect(await texts(a, NOTE)).toEqual(["one", "two", "three"]);
});

test("nothing readable is in the folder", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera", { name: "Kitchen laptop" });
  await write(a, NOTE, "100", "the secret plan", "Secret title");
  await a.sync.run();
  expect(folder.files.size).toBeGreaterThan(0);
  for (const [path, bytes] of folder.files) {
    const all = path + Buffer.from(bytes).toString("latin1");
    for (const word of [
      "secret",
      "Secret",
      "Kitchen",
      NOTE,
      USER.id,
      USER.email
    ])
      expect(all).not.toContain(word);
  }
});

test("a deleted version stays deleted everywhere", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  const late = await computer(folder, "computerc");
  await write(a, NOTE, "100", "one");
  await write(a, NOTE, "200", "two");
  await runAll(a, b, late);

  // deleted on a computer that didn't make it
  const [oldest] = await b.db.noteHistory
    .get(NOTE)
    .items(undefined, { sortBy: "dateModified", sortDirection: "asc" });
  await b.db.noteHistory.remove(oldest.id);
  await delay(5);
  await runAll(b, a);
  expect(await texts(a, NOTE)).toEqual(["two"]);
  await runAll(late, a, b);
  for (const x of [a, b, late]) expect(await texts(x, NOTE)).toEqual(["two"]);
});

test("locking or deleting a note clears its versions on every computer, and out of the folder", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await write(b, NOTE, "200", "two");
  await write(a, OTHER, "100", "another note");
  await runAll(a, b);
  expect(await texts(a, NOTE)).toHaveLength(2);

  await b.db.noteHistory.clearSessions(NOTE); // what locking and deleting do
  await delay(5);
  await runAll(b, a);
  for (const x of [a, b]) {
    expect(await texts(x, NOTE)).toEqual([]);
    expect(await texts(x, OTHER)).toEqual(["another note"]);
  }
  const account = await accountFolder(USER.id);
  const key = await derivePackKey(KEY);
  for (const [path, bytes] of folder.files) {
    const [, device, name] = path.split("/");
    const pack = await openPack(bytes, name, device, account, [key]);
    expect(pack.versions.filter((v) => v.noteId === NOTE)).toEqual([]);
  }

  // what is written afterwards is kept
  await write(a, NOTE, "900", "after");
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["after"]);
});

test("a restored backup doesn't bring deleted versions back", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await runAll(a, b);
  const rows = {
    sessions: await a.db.sql().selectFrom("notehistory").selectAll().execute(),
    contents: await a.db
      .sql()
      .selectFrom("sessioncontent")
      .selectAll()
      .execute()
  };
  await a.db.noteHistory.clearSessions(NOTE);
  await delay(5);
  await runAll(a, b);

  await a.db.noteHistory.sessionContent.collection.put(rows.contents as any);
  await a.db.noteHistory.collection.put(rows.sessions as any);
  expect(await texts(a, NOTE)).toEqual(["one"]);
  await runAll(a, b);
  for (const x of [a, b]) expect(await texts(x, NOTE)).toEqual([]);
});

test("a file still on its way, or missing, deletes nothing and is tried again", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await a.sync.run();
  const [path] = folder.of("computera");
  const whole = folder.files.get(path)!;

  folder.files.set(path, whole.slice(0, whole.length / 2));
  expect(await b.sync.run()).toMatchObject({ received: 0, waiting: 1 });
  folder.files.set(path, whole);
  expect(await b.sync.run()).toMatchObject({ received: 1, waiting: 0 });

  // the whole folder gone, as an unmounted share is
  folder.files.clear();
  await b.sync.run();
  expect(await texts(b, NOTE)).toEqual(["one"]);
});

test("a changed, swapped or foreign file is refused", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await a.sync.run();
  const [path] = folder.of("computera");
  const [account, , name] = path.split("/");
  const bytes = folder.files.get(path)!;

  // passed off as another computer's
  folder.files.clear();
  folder.files.set(`${account}/computerx/${name}`, bytes);
  expect(await b.sync.run()).toMatchObject({ received: 0, waiting: 1 });

  // of another account
  folder.files.clear();
  const stranger = await computer(folder, "strangerr", {
    key: { ...KEY, key: "YW5vdGhlciBrZXkgZW50aXJlbHksIG5vdCBvdXJz" }
  });
  await write(stranger, NOTE, "100", "not yours");
  await stranger.sync.run();
  expect(await b.sync.run()).toMatchObject({ received: 0, unreadable: 1 });
  expect(await texts(b, NOTE)).toEqual([]);
});

test("a note locked here takes in no readable version, even one made after the lock", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await b.db.notes.add({
    id: NOTE,
    title: "Trip",
    content: { type: "tiptap", data: p("secret") }
  });
  await b.db.vault.create("password");
  await b.db.vault.add(NOTE);
  await delay(5);
  await write(a, NOTE, "100", "secret, and more"); // it hasn't heard of the lock
  await a.sync.run();
  await b.sync.run();
  expect(await texts(b, NOTE)).toEqual([]);
});

test("signing out and in again takes this computer's own versions back", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  await write(a, NOTE, "100", "one");
  await write(a, NOTE, "200", "two");
  await a.sync.run();

  const again = await computer(folder, "computera"); // an empty database
  await again.sync.run();
  expect(await texts(again, NOTE)).toEqual(["one", "two"]);
  const { sessions } = {
    sessions: await again.db.noteHistory.get(NOTE).items()
  };
  expect(sessions.map((s) => s.id).sort()).toEqual([
    `${NOTE}_100`,
    `${NOTE}_200`
  ]);
  expect(await again.sync.run()).toMatchObject({ received: 0, sent: 0 });
});

test("a home folder copied to another computer doesn't double anything", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  await write(a, NOTE, "100", "one");
  await a.sync.run();
  const copy = await computer(folder, "computerb");
  for (const table of ["notehistory", "sessioncontent", "kv"] as const)
    for (const row of await a.db
      .sql()
      .selectFrom(table as any)
      .selectAll()
      .execute())
      await copy.db
        .sql()
        .replaceInto(table as any)
        .values(row as any)
        .execute();
  await runAll(copy, a);
  for (const x of [a, copy]) expect(await texts(x, NOTE)).toEqual(["one"]);
});

test("files stay few, and old ones go only after new ones are there", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  for (let i = 0; i < 30; i++) {
    await write(a, NOTE, String(100 + i), `edit ${i}`);
    await a.sync.run();
    expect(folder.of("computera").length).toBeLessThanOrEqual(2);
  }
  await b.sync.run();
  expect(await texts(b, NOTE)).toHaveLength(30);
});

test("many versions are split over packs", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  for (let i = 0; i < 450; i++)
    await a.db.noteHistory.add(String(i), {
      noteId: NOTE,
      title: "Trip",
      type: "tiptap",
      data: p(`edit ${i}`)
    });
  await a.sync.run();
  expect(folder.of("computera").length).toBe(3);
  await b.sync.run();
  expect(await texts(b, NOTE)).toHaveLength(450);
});

test("the plan's limit counts every computer's versions together", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  for (const x of [a, b]) x.db.options.maxNoteVersions = async () => 3;
  for (let i = 0; i < 3; i++) {
    await write(a, NOTE, `1${i}`, `a${i}`);
    await write(b, NOTE, `1${i}`, `b${i}`);
  }
  await runAll(a, b);
  await a.db.noteHistory.cleanup();
  expect(await texts(a, NOTE)).toEqual(["b1", "a2", "b2"]);
  expect(await texts(b, NOTE)).toEqual(["b1", "a2", "b2"]);
});

test("after a new account key, packs are written again with it", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await a.sync.run();
  const NEW = { ...KEY, key: "YSBuZXcga2V5IGZvciB0aGUgYWNjb3VudCwgdG9v" };
  const both = [
    { version: KEY_VERSION.LEGACY, key: KEY },
    { version: KEY_VERSION.DEK, key: NEW }
  ] as any;
  a.keys.mockResolvedValue(both);
  await a.sync.run();
  b.keys.mockResolvedValue([{ version: KEY_VERSION.DEK, key: NEW }] as any);
  expect(await b.sync.run()).toMatchObject({ received: 1, unreadable: 0 });
});

test("signed out, it does nothing", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  vi.spyOn(a.db.user, "getUser").mockResolvedValue(undefined);
  await write(a, NOTE, "100", "one");
  expect(await a.sync.run()).toBeUndefined();
  expect(folder.files.size).toBe(0);
});

test("versions from other computers are never collected for Notesnook's server", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "100", "one");
  await runAll(a, b);
  const rows = [
    ...(await b.db.sql().selectFrom("notehistory").selectAll().execute()),
    ...(await b.db.sql().selectFrom("sessioncontent").selectAll().execute())
  ];
  expect(rows).toHaveLength(2);
  expect(rows.every((row: any) => !!row.localOnly)).toBe(true);
  b.keys.mockResolvedValue([
    { version: KEY_VERSION.LEGACY, key: { password: "x" } }
  ] as any);
  for await (const chunk of b.db.syncer.sync.collector.collect(100, true))
    for (const item of chunk.items)
      expect(rows.map((row) => row.id)).not.toContain(item.id);
});

test("access rules go along, both ways, and settle", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  const has: Record<string, { clock: number; what: string }[]> = {
    a: [{ clock: 1, what: "from a" }],
    b: []
  };
  const share = (name: string, c: Computer) =>
    new HistorySync(
      c.db,
      folder.for(c.id),
      { id: c.id, name },
      {
        all: () => has[name],
        merge: (records) => {
          for (const record of records as any[])
            if (!has[name].some((r) => r.what === record.what))
              has[name].push(record);
        }
      }
    );
  const [sa, sb] = [share("a", a), share("b", b)];
  await sa.run();
  await sb.run();
  expect(has.b).toEqual([{ clock: 1, what: "from a" }]);
  has.b.push({ clock: 2, what: "from b" });
  for (let i = 0; i < 3; i++) for (const s of [sb, sa]) await s.run();
  expect(has.a).toEqual(has.b);
  const files = [...folder.files.keys()];
  for (const s of [sb, sa]) await s.run();
  expect([...folder.files.keys()]).toEqual(files);
  // a computer that doesn't share them neither reads nor loses them
  await b.sync.run();
  expect(has.a).toHaveLength(2);
});

test("sync off withdraws a note even from mixed packs and keeps local history", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "1", "shared");
  for (let i = 0; i < 3; i++) await write(a, OTHER, String(i), "other");
  await runAll(a, b);
  await a.db.notes.add({ id: NOTE, localOnly: true });
  await write(a, NOTE, "2", "local edit");
  await runAll(a, b);
  expect(await texts(a, NOTE)).toEqual(["shared", "local edit"]);
  expect(await texts(b, NOTE)).toEqual([]);
  expect(await texts(b, OTHER)).toHaveLength(3);
  const late = await computer(folder, "computerlate");
  await late.sync.run();
  expect(await texts(late, NOTE)).toEqual([]);
  await b.db.noteHistory.clearSessions(NOTE);
  await runAll(b, a);
  expect(await texts(a, NOTE)).toEqual(["shared", "local edit"]);
});

test("a withdrawal preserves the other computer's own offline edits", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "1", "shared");
  await runAll(a, b);
  await write(b, NOTE, "2", "own offline edit");
  await a.db.notes.add({ id: NOTE, localOnly: true });
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["own offline edit"]);
  expect(await texts(a, NOTE)).toEqual(["shared"]);
  await a.db.notes.add({ id: NOTE, localOnly: false });
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["shared", "own offline edit"]);
  expect(await texts(a, NOTE)).toEqual(["shared", "own offline edit"]);
});

test("local only notes neither publish nor import versions", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await a.db.notes.add({ id: NOTE, title: "Mine", localOnly: true });
  await write(a, NOTE, "1", "private");
  await a.sync.run();
  expect(folder.files.size).toBe(0);
  await write(b, NOTE, "2", "theirs");
  await runAll(b, a);
  expect(await texts(a, NOTE)).toEqual(["private"]);
});

test("a stopped run cannot save or publish after a late listing", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  await write(a, NOTE, "1", "one");
  const transport = folder.for(a.id);
  transport.list = async () => {
    sync.stop();
    return [];
  };
  const sync = new HistorySync(a.db, transport, { id: a.id, name: "a" });
  expect(await sync.run()).toBeUndefined();
  expect(folder.files.size).toBe(0);
  expect(await a.db.kv().read("daHistorySync")).toBeUndefined();
});

test("missing own packs are republished with rules and deletion records", async () => {
  const first = new Folder();
  const a = await computer(first, "computera");
  const device = { id: a.id, name: "a" };
  const rules = { all: () => [{ clock: 1 }], merge: vi.fn() };
  await write(a, NOTE, "1", "one");
  await write(a, OTHER, "2", "two");
  await a.sync.run();
  await a.db.noteHistory.clearSessions(OTHER);
  await a.sync.run();
  await new HistorySync(a.db, first.for(a.id), device, rules).run();
  for (const folder of [new Folder(), new Folder()]) {
    const next = new HistorySync(a.db, folder.for(a.id), device, rules);
    expect(await next.run()).toMatchObject({ sent: 1 });
    const b = await computer(folder, "computerb");
    expect(await b.sync.run()).toMatchObject({ received: 1 });
    expect(await texts(b, NOTE)).toEqual(["one"]);
    expect(((await b.db.kv().read("daHistorySync")) as any).markers).toEqual([
      expect.objectContaining({ noteId: OTHER })
    ]);
    const merge = vi.fn();
    const enabled = new HistorySync(
      b.db,
      folder.for(b.id),
      { id: b.id, name: "b" },
      { all: () => [], merge }
    );
    await enabled.run();
    await enabled.run();
    expect(merge).toHaveBeenCalledWith([{ clock: 1 }]);
    expect(merge).toHaveBeenCalledTimes(1);
  }
});

test("deletion-only sync reports the removed rows", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "1", "one");
  await runAll(a, b);
  await a.db.noteHistory.clearSessions(NOTE);
  await a.sync.run();
  expect(await b.sync.run()).toMatchObject({ received: 0, removed: 1 });
  expect(await b.sync.run()).toMatchObject({ removed: 0 });
});

test("vault history rewrites reach original authors and other peers without changing dates", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  const c = await computer(folder, "computerc");
  for (const x of [a, b]) {
    x.db.options.daFullerHistory = () => true;
    await x.db.notes.add({
      id: NOTE,
      title: "Trip",
      content: { type: "tiptap", data: p("first") }
    });
    await x.db.vault.create("old");
    await x.db.vault.add(NOTE);
    await x.sync.run();
  }
  await runAll(a, b);
  for (const x of [a, b])
    await x.db.vault.save({
      id: NOTE,
      sessionId: x.id,
      content: { type: "tiptap", data: p(x.id) }
    });
  await runAll(a, b, c);
  const dates = async (x: Computer) =>
    (await x.db.noteHistory.get(NOTE).items())
      .map((s) => s.dateModified)
      .sort();
  const before = await dates(a);
  expect(before).toHaveLength(2);
  await a.db.vault.changePassword("old", "new");
  await runAll(a, b, c);
  for (const x of [a, b, c]) {
    const sessions = (await x.db.noteHistory.get(NOTE).items()).filter((s) =>
      before.includes(s.dateModified)
    );
    expect(sessions).toHaveLength(2);
    for (const s of sessions) {
      const content = await x.db.noteHistory.content(s.id);
      const opened = await x.db.vault.decryptContent(content as any, "new");
      expect([p(a.id), p(b.id)]).toContain(opened.data);
      if (x !== c) {
        await x.db.noteHistory.restore(s.id);
        // The editor assigns IDs to paragraphs as it opens a restored note.
        const restored = await x.db.vault.open(NOTE, "new");
        expect(
          restored?.content?.data.replace(/ data-block-id="[^"]*"/g, "")
        ).toEqual(opened.data);
      }
    }
  }
});

test("account replacement while listing does not publish to the old destination", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  await write(a, NOTE, "1", "one");
  const transport = folder.for(a.id);
  transport.list = async () => {
    vi.spyOn(a.db.user, "getUser").mockResolvedValue({
      ...USER,
      id: "other-user"
    } as any);
    return [];
  };
  const sync = new HistorySync(a.db, transport, { id: a.id, name: "a" });
  expect(await sync.run()).toBeUndefined();
  expect(folder.files.size).toBe(0);
});

test("ordinary sync-off tombstones do not rebound as DA history deletions", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  b.db.options.daFullerHistory = () => true;
  await write(a, NOTE, "1", "shared");
  await b.db.notes.add({
    id: NOTE,
    title: "Trip",
    content: { type: "tiptap", data: p("shared") }
  });
  await runAll(a, b);
  await a.db.notes.add({ id: NOTE, localOnly: true });
  await write(a, NOTE, "2", "local");
  const tombstone = {
    id: NOTE,
    deleted: true,
    dateModified: Date.now() + 1000
  };
  const decrypt = vi
    .spyOn(b.db.storage(), "decryptMulti")
    .mockResolvedValueOnce([JSON.stringify(tombstone)]);
  await b.db.syncer.sync.processChunk(
    {
      type: "note",
      count: 1,
      items: [{ id: NOTE, v: CURRENT_DATABASE_VERSION }] as any
    },
    [{ version: KEY_VERSION.LEGACY, key: {} as any }],
    { type: "full" }
  );
  decrypt.mockRestore();
  await (b.db.syncer.sync as any).receivedHistory.finish();
  expect(await b.db.notes.note(NOTE)).toBeUndefined();
  await runAll(b, a);
  expect(await texts(b, NOTE)).toEqual([]);
  expect(await texts(a, NOTE)).toEqual(["shared", "local"]);
  expect(((await b.db.kv().read("daHistorySync")) as any).markers).toEqual([]);
});

test("stopping after a peer read ignores its versions", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "1", "other");
  await a.sync.run();
  const transport = folder.for(b.id);
  const read = transport.read;
  transport.stop = vi.fn();
  transport.read = async (...args) => {
    const bytes = await read(...args);
    sync.stop();
    return bytes;
  };
  const sync = new HistorySync(b.db, transport, { id: b.id, name: "b" });
  expect(await sync.run()).toBeUndefined();
  expect(transport.stop).toHaveBeenCalledOnce();
  expect(await texts(b, NOTE)).toEqual([]);
});

test("ordinary sync reporting a late lock preserves the newer DA vault version", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  b.db.options.daFullerHistory = () => true;
  await write(a, NOTE, "1", "public");
  await b.db.notes.add({
    id: NOTE,
    title: "Trip",
    content: { type: "tiptap", data: p("public") }
  });
  await b.db.sql().updateTable("content").set({ synced: true }).execute();
  const old = (await b.db.content.findByNoteId(NOTE))!;
  await runAll(a, b);
  await a.db.vault.create("vault");
  await a.db.vault.add(NOTE);
  const locked = (await a.db.content.findByNoteId(NOTE))!;
  await a.db.vault.save({
    id: NOTE,
    sessionId: "after",
    content: { type: "tiptap", data: p("private") }
  });
  await runAll(a, b);
  const change = {
    ...locked,
    id: old.id,
    dateModified: old.dateModified + 3600000,
    dateEdited: old.dateEdited + 3600000
  };
  const decrypt = vi
    .spyOn(b.db.storage(), "decryptMulti")
    .mockResolvedValueOnce([JSON.stringify(change)]);
  await b.db.syncer.sync.processChunk(
    {
      type: "content",
      count: 1,
      items: [{ id: old.id, v: CURRENT_DATABASE_VERSION }] as any
    },
    [{ version: KEY_VERSION.LEGACY, key: {} as any }],
    { type: "full" }
  );
  decrypt.mockRestore();
  await (b.db.syncer.sync as any).receivedHistory.finish();
  expect((await b.db.content.findByNoteId(NOTE))?.locked).toBe(true);
  await runAll(b, a);
  for (const x of [a, b]) {
    const rows = await x.db.noteHistory.get(NOTE).items();
    expect(rows).toHaveLength(1);
    expect(rows[0].locked).toBe(true);
  }
});

test("a note locked on a phone leaves no readable version in the folder", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  a.db.options.daFullerHistory = () => true;
  await write(a, NOTE, "1", "secret");
  // enough others for the pack not to be written again anyway
  for (let i = 0; i < 110; i++) await write(a, OTHER, String(i), `other ${i}`);
  await a.sync.run();
  await a.db.sql().updateTable("content").set({ synced: true }).execute();
  const content = (await a.db.content.findByNoteId(NOTE))!;
  await receive(a, "content", {
    ...content,
    locked: true,
    data: await a.db
      .storage()
      .encrypt({ password: "vault" }, JSON.stringify(p("secret"))),
    dateModified: content.dateModified + 3600000,
    dateEdited: content.dateEdited + 3600000
  });
  await a.sync.run();
  const versions = await inFolder(folder);
  expect(versions.filter((v) => v.noteId === NOTE)).toEqual([]);
  expect(versions).toHaveLength(110);
});

test("versions still come when their pack was there before their note", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "1", "one");
  await sendNote(a, b, NOTE);
  await runAll(a, b);
  await a.db.notes.localOnly(true, NOTE);
  await sendNote(a, b, NOTE);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual([]);
  await delay(5);
  await a.db.notes.localOnly(false, NOTE);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual([]); // the note is still deleted there
  await sendNote(a, b, NOTE);
  await b.sync.run();
  expect(await texts(b, NOTE)).toEqual(["one"]);
});

test("versions skipped for a local-only note come once it is shared", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  await write(a, NOTE, "1", "one");
  await b.db.notes.add({ id: NOTE, title: "Mine", localOnly: true });
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual([]);
  await b.db.notes.localOnly(false, NOTE);
  await b.sync.run();
  expect(await texts(b, NOTE)).toEqual(["one"]);
});

test("a third computer's versions come back after a withdrawal it never saw", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  const c = await computer(folder, "computerc");
  await write(a, NOTE, "1", "a");
  await write(c, NOTE, "2", "c");
  await runAll(a, b, c);
  await a.db.notes.localOnly(true, NOTE);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual([]);
  await a.db.notes.localOnly(false, NOTE);
  await runAll(a, b);
  await b.sync.run();
  expect(await texts(b, NOTE)).toEqual(["a", "c"]);
});

test("history deleted while history sync is paused, or stopping, goes from the others", async () => {
  for (const when of ["paused", "stopping"]) {
    const folder = new Folder();
    const a = await computer(folder, "computera");
    const b = await computer(folder, "computerb");
    await write(a, NOTE, "1", "one");
    await runAll(a, b);
    expect(await texts(b, NOTE)).toEqual(["one"]);
    await a.db.vault.create("vault");
    a.sync.stop();
    if (when === "stopping") {
      const transport = folder.for(a.id);
      transport.list = async () => {
        await a.db.vault.add(NOTE);
        last.stop();
        return [];
      };
      const last = new HistorySync(a.db, transport, { id: a.id, name: "a" });
      expect(await last.run()).toBeUndefined();
    } else await a.db.vault.add(NOTE);
    a.sync = new HistorySync(a.db, folder.for(a.id), { id: a.id, name: "a" });
    await runAll(a, b);
    expect(await texts(b, NOTE)).toEqual([]);
    expect(await a.db.kv().read("daHistoryDeletions")).toEqual([]);
  }
});

test("deleting a local-only note for good is no other computer's affair", async () => {
  const folder = new Folder();
  const a = await computer(folder, "computera");
  const b = await computer(folder, "computerb");
  const late = await computer(folder, "computerlate");
  await write(a, NOTE, "1", "shared");
  await runAll(a, b, late);
  await write(b, NOTE, "2", "own edit");
  await a.db.notes.localOnly(true, NOTE);
  await runAll(a, b);
  await a.db.notes.moveToTrash(NOTE);
  await a.db.trash.delete(NOTE);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["own edit"]);
  // what was shared before still goes from one that hadn't heard yet
  await late.sync.run();
  expect(await texts(late, NOTE)).toEqual([]);
});

test("a version from the phone is in the folder once, wherever that is", async () => {
  const first = new Folder();
  const a = await computer(first, "computera");
  const b = await computer(first, "computerb");
  const id = `${NOTE}_received-1000`;
  const common = {
    dateCreated: 1000,
    dateModified: 1000,
    localOnly: true,
    locked: false
  };
  await a.db.noteHistory.sessionContent.collection.put([
    {
      ...common,
      type: "sessioncontent",
      id: makeSessionContentId(id),
      data: p("from the phone"),
      contentType: "tiptap",
      title: "Trip",
      compressed: false
    }
  ]);
  await a.db.noteHistory.collection.put([
    {
      ...common,
      type: "session",
      id,
      sessionContentId: makeSessionContentId(id),
      noteId: NOTE
    }
  ]);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["from the phone"]);
  expect((await inFolder(first)).map((v) => v.device)).toEqual([a.id]);
  // in another folder, where the first isn't yet, the second has to
  const second = new Folder();
  const sync = new HistorySync(b.db, second.for(b.id), { id: b.id, name: "b" });
  await sync.run();
  expect((await inFolder(second)).map((v) => v.device)).toEqual([b.id]);
});

test.each([1, 2, 3, 4, 5, 6, 7, 8])(
  "random edits, deletions and local-only switches settle, and leak nothing (%i)",
  async (seed) => {
    const notes = [NOTE, OTHER, "7b2aaa23f61b0dca8d9d3ed3"];
    const settled = { received: 0, removed: 0, sent: 0, waiting: 0 };
    let state = seed * 7919;
    const random = () =>
      (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)];
    const folder = new Folder();
    const all = await Promise.all(
      ["computera", "computerb", "computerc"].map((id) => computer(folder, id))
    );
    const isLocal = async ({ db }: Computer, note: string) =>
      !!(await db.notes.note(note))?.localOnly;
    /** Written while their note was local-only: text to computer and note. */
    const secret = new Map<string, [Computer, string]>();
    const deleted = new Set<string>();
    for (let step = 0; step < 40; step++) {
      const [c, note, what] = [pick(all), pick(notes), random()];
      if (what < 0.4) {
        const text = `${seed}.${step}`;
        await write(c, note, String(step), text);
        if (await isLocal(c, note)) secret.set(p(text), [c, note]);
      } else if (what < 0.5) {
        if (await isLocal(c, note)) continue;
        for (const text of await texts(c, note)) deleted.add(text);
        await c.db.noteHistory.clearSessions(note);
        await delay(3);
      } else if (what < 0.6 && (await c.db.notes.note(note))) {
        const toLocal = !(await isLocal(c, note));
        await c.db.notes.localOnly(toLocal, note);
        if (!toLocal)
          for (const [text, [by, of]] of secret)
            if (by === c && of === note) secret.delete(text);
      } else {
        await c.sync.run();
        const there = new Set((await inFolder(folder)).map((v) => v.data));
        for (const text of secret.keys()) expect(there).not.toContain(text);
      }
    }
    for (const c of all)
      for (const note of notes)
        if (await isLocal(c, note)) await c.db.notes.localOnly(false, note);
    for (let round = 0; round < 3; round++) await runAll(...all);
    for (const c of all) expect(await c.sync.run()).toMatchObject(settled);
    for (const note of notes) {
      const has = await Promise.all(all.map((c) => texts(c, note)));
      expect(has[1].sort()).toEqual(has[0].sort());
      expect(has[2].sort()).toEqual(has[0]);
      for (const text of has[0]) expect(deleted).not.toContain(text);
    }
  }
);

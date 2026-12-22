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

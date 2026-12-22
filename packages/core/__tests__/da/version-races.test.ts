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

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  Computer,
  Folder,
  NOTE,
  computer,
  inFolder,
  p,
  receive,
  runAll,
  texts,
  write
} from "./computers.js";

/**
 * The same edit comes twice, by Notesnook's sync and by history sync, and
 * either can be first. Here the clock only moves when told to.
 */
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const pass = (time: number) => vi.setSystemTime(Date.now() + time);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // the start of five minutes for which there is one received version
  vi.setSystemTime(Math.ceil(Date.now() / (5 * MINUTE)) * 5 * MINUTE);
});
afterEach(() => {
  vi.useRealTimers();
});

async function computers(count: number, fuller = true) {
  const folder = new Folder();
  const ids = ["computera", "computerb", "computerc"].slice(0, count);
  const all = await Promise.all(ids.map((id) => computer(folder, id)));
  for (const { db } of all) db.options.daFullerHistory = () => fuller;
  return { folder, all };
}

/** Types on a computer, as one version of its editor. */
async function type(c: Computer, session: string, text: string, time = SECOND) {
  await write(c, NOTE, session, text);
  pass(time);
}

/** The note as Notesnook's server gets it, and passes it on. */
async function send({ db }: Computer) {
  const note = (await db.notes.collection.records([NOTE]))[NOTE] as any;
  const stored = await db.content.collection.records([note.contentId]);
  for (const table of ["content", "notes"] as const)
    await db.sql().updateTable(table).set({ synced: true }).execute();
  return JSON.parse(JSON.stringify({ note, content: stored[note.contentId] }));
}
async function arrive(to: Computer, { note, content }: any) {
  await receive(to, "content", { ...content, synced: undefined });
  await receive(to, "note", { ...note, synced: undefined });
}
/** What a phone makes of the note, a given time from now. */
const onPhone = ({ note, content }: any, text: string, time = 0) => {
  const date = Date.now() + time;
  return {
    note,
    content: { ...content, data: p(text), dateEdited: date, dateModified: date }
  };
};
const ids = async ({ db }: Computer) =>
  (
    await db.noteHistory.get(NOTE).items(undefined, {
      sortBy: "dateModified",
      sortDirection: "asc"
    })
  ).map((v) => v.id);
const received = async (c: Computer) =>
  (await ids(c)).filter((id) => id.includes("_received-"));

test.each([
  "s1 s2 tor",
  "s1 tor s2",
  "tor s1 s2",
  "s2 tor",
  "tor s2",
  "s1 tor1 s2 tor",
  "tor1 s1 tor s2",
  "tor1 s2 tor"
])("an edit made on one computer is on the other once: %s", async (order) => {
  const {
    all: [a, b]
  } = await computers(2);
  await type(a, "0", "base", 10 * MINUTE);
  await arrive(b, await send(a));
  await runAll(a, b);

  await type(a, "1", "base, and mo");
  const s1 = await send(a);
  if (order.includes("tor1")) await a.sync.run();
  await type(a, "1", "base, and more");
  const s2 = await send(a);
  for (const what of order.split(" "))
    if (what === "s1") await arrive(b, s1);
    else if (what === "s2") await arrive(b, s2);
    else if (what === "tor1") await b.sync.run();
    else await runAll(a, b);
  await runAll(a, b);

  for (const c of [a, b]) {
    expect(await texts(c, NOTE)).toEqual(["base", "base, and more"]);
    expect(await received(c)).toEqual([]);
  }
  expect(await a.sync.run()).toMatchObject({ received: 0, sent: 0 });
  expect(await b.sync.run()).toMatchObject({ received: 0, sent: 0 });
});

test("an hour of typing on one computer gives the same twelve versions on all, and pushes out none", async () => {
  const {
    folder,
    all: [a, b, c]
  } = await computers(3);
  for (const { db } of [a, b, c]) db.options.maxNoteVersions = async () => 20;
  for (let i = 0; i < 6; i++) await type(a, `old${i}`, `old ${i}`, 10 * MINUTE);
  for (const other of [b, c]) await arrive(other, await send(a));
  await runAll(a, b, c);

  pass(3 * MINUTE); // its editor's five minutes aren't those of the clock
  let text = "";
  for (let i = 0; i < 120; i++) {
    text += ` word${i}`;
    // the last word is still being typed when it is first sent
    await type(a, `new${Math.floor(i / 10)}`, text.slice(0, -1), 20 * SECOND);
    const sent = await send(a);
    await arrive(b, sent);
    if (i % 3 === 0) await arrive(c, sent);
    await type(a, `new${Math.floor(i / 10)}`, text, 10 * SECOND);
    if (i % 4 === 0) for (const each of [a, b, c]) await each.sync.run();
  }
  const sent = await send(a);
  for (const other of [b, c]) await arrive(other, sent);
  await runAll(a, b, c);
  await runAll(a, b, c);

  const expected = await texts(a, NOTE);
  expect(expected.slice(0, 6)).toEqual(
    [0, 1, 2, 3, 4, 5].map((i) => `old ${i}`)
  );
  expect(expected).toHaveLength(18);
  for (const each of [a, b, c]) {
    expect(await texts(each, NOTE)).toEqual(expected);
    expect(await received(each)).toEqual([]);
  }
  expect(await inFolder(folder)).toHaveLength(18);
}, 60000);

test("what a phone wrote while a computer was in use stays, on every computer", async () => {
  const {
    all: [a, b, c]
  } = await computers(3);
  await type(a, "0", "base", 10 * MINUTE);
  const base = await send(a);
  for (const other of [b, c]) await arrive(other, base);
  await runAll(a, b, c);

  await type(a, "1", "base, here", 30 * SECOND);
  const phone = onPhone(base, "base, from the phone");
  pass(30 * SECOND);
  for (const each of [a, b, c]) await arrive(each, phone);
  await runAll(a, b, c);
  await type(a, "1", "base, here and on", 5 * MINUTE);
  const sent = await send(a);
  for (const other of [b, c]) await arrive(other, sent);
  await runAll(a, b, c);
  await runAll(a, b, c);

  for (const each of [a, b, c])
    expect((await texts(each, NOTE)).sort()).toEqual([
      "base",
      "base, from the phone",
      "base, here and on"
    ]);
});

test("a phone's edits are on every computer once, though each receives them", async () => {
  const {
    all: [a, b]
  } = await computers(2);
  await type(a, "0", "base", 10 * MINUTE);
  const base = await send(a);
  await arrive(b, base);
  await runAll(a, b);
  for (let i = 1; i <= 6; i++) {
    const phone = onPhone(base, `phone ${i}`);
    // now one is first, then the other
    for (const each of i % 2 ? [a, b] : [b, a]) {
      await arrive(each, phone);
      await each.sync.run();
    }
    pass(3 * MINUTE);
  }
  await runAll(a, b);
  expect(await texts(a, NOTE)).toEqual([
    "base",
    "phone 2",
    "phone 4",
    "phone 5",
    "phone 6"
  ]);
  expect(await ids(b)).toEqual(
    (await ids(a)).map((id) => id.replace(/_0$/, "_from-computera-0"))
  );
  expect(await texts(b, NOTE)).toEqual(await texts(a, NOTE));
  expect(await a.sync.run()).toMatchObject({ received: 0, sent: 0 });
  expect(await b.sync.run()).toMatchObject({ received: 0, sent: 0 });
});

test("a later text of the same five minutes reaches a computer that missed it", async () => {
  const {
    all: [a, b, c]
  } = await computers(3);
  await type(a, "0", "base", 10 * MINUTE);
  const base = await send(a);
  for (const other of [b, c]) await arrive(other, base);
  await runAll(a, b, c);
  const first = onPhone(base, "phone, fir");
  await arrive(a, first);
  await a.sync.run();
  await arrive(b, first);
  await b.sync.run();
  pass(20 * SECOND);
  await arrive(b, onPhone(base, "phone, first"));
  await runAll(b, a, c);
  for (const each of [a, b, c])
    expect(await texts(each, NOTE)).toEqual(["base", "phone, first"]);
});

test("an edit to a locked note is on the other computer once", async () => {
  for (const order of ["note first", "version first"]) {
    const {
      all: [a, b]
    } = await computers(2);
    await type(a, "0", "base");
    await a.db.vault.create("password");
    await a.db.vault.add(NOTE);
    pass(10 * MINUTE);
    await arrive(b, await send(a));
    await runAll(a, b);
    const before = await ids(b);
    await a.db.vault.save({
      id: NOTE,
      sessionId: "1",
      content: { type: "tiptap", data: p("locked, and more") }
    });
    pass(SECOND);
    const sent = await send(a);
    if (order === "note first") await arrive(b, sent);
    await runAll(a, b);
    if (order === "version first") await arrive(b, sent);
    await runAll(a, b);
    expect(await ids(b)).toEqual([...before, `${NOTE}_from-computera-1`]);
    expect(await received(a)).toEqual([]);
  }
});

test("versions that came while a note was still locked here are there once it is unlocked", async () => {
  const {
    all: [a, b]
  } = await computers(2, false);
  await type(a, "0", "base", 10 * MINUTE);
  await a.db.vault.create("password");
  await a.db.vault.add(NOTE);
  pass(MINUTE);
  await arrive(b, await send(a));
  await runAll(a, b);
  await a.db.vault.remove(NOTE, "password");
  pass(MINUTE);
  await type(a, "1", "unlocked", 10 * MINUTE);
  await type(a, "2", "unlocked, and more", MINUTE);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual([]); // it hasn't heard of the unlock
  expect(await b.sync.run()).toMatchObject({ received: 0 });

  await arrive(b, await send(a));
  expect(await b.sync.run()).toMatchObject({ received: 2 });
  expect(await texts(b, NOTE)).toEqual(["unlocked", "unlocked, and more"]);
  expect(await b.sync.run()).toMatchObject({ received: 0 });
});

/** A version of another computer, as it is when opened to look at. */
async function look({ db }: Computer, id: string) {
  const session = (await db.noteHistory.session(id))!;
  const { data, type, title } = (await db.noteHistory.content(id))!;
  const { noteId, dateModified } = session;
  return { data, type, title, noteId, dateModified } as Required<
    NonNullable<Parameters<typeof db.noteHistory.restore>[1]>
  >;
}
const text = async ({ db }: Computer) =>
  String((await db.content.findByNoteId(NOTE))?.data).replace(/<[^>]*>/g, "");
const withoutIds = (html: string) =>
  html.replace(/ data-block-id="[^"]*"/g, "");

test("restoring gives what was shown, though it was written to since", async () => {
  for (const since of ["nothing", "written to", "removed"]) {
    const {
      all: [a, b]
    } = await computers(2, false);
    await type(a, "1", "good text");
    await arrive(b, await send(a));
    await runAll(a, b);
    const id = `${NOTE}_from-computera-1`;
    const shown = await look(b, id);
    if (since === "written to") {
      await type(a, "1", "oops");
      await arrive(b, await send(a));
      await runAll(a, b);
      expect((await look(b, id)).data).toBe(p("oops"));
    } else if (since === "removed") {
      await b.db.noteHistory.remove(id);
      await write(b, NOTE, "2", "oops");
    }
    pass(SECOND);
    await b.db.noteHistory.restore(id, shown);
    expect(await text(b)).toBe("good text");
    expect((await b.db.notes.note(NOTE))?.title).toBe("Trip");
  }
});

test("restoring puts no readable text into a note locked since", async () => {
  const {
    all: [a]
  } = await computers(1, false);
  await type(a, "1", "secret");
  const id = `${NOTE}_1`;
  const shown = await look(a, id);
  await a.db.vault.create("password");
  await a.db.vault.add(NOTE);
  await expect(a.db.noteHistory.restore(id, shown)).rejects.toThrow("locked");
  expect(await a.db.content.findByNoteId(NOTE)).toMatchObject({ locked: true });
  expect(await texts(a, NOTE)).toEqual([]);
});

test.each([
  // these once left a version on one computer only
  ["on", 24],
  ["mixed", 9],
  ["mixed", 14],
  ["on", 1],
  ["on", 2],
  ["off", 1],
  ["off", 2],
  ["mixed", 1]
])(
  "three computers and a phone, in any order, end with the same versions (%s, %i)",
  async (mode, seed) => {
    let state = seed * 7919 + mode.length;
    const random = () =>
      (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const {
      all,
      all: [a, b]
    } = await computers(3, mode === "on");
    if (mode === "mixed") b.db.options.daFullerHistory = () => true;
    const phone = await computer(new Folder(), "phonephone");
    const devices = [...all, phone];

    await type(a, "s0", "000", 3);
    let server = await send(a);
    const has = new Map<Computer, any>();
    const unsent = new Set<Computer>();
    const push = async (from: Computer) => {
      if (!unsent.delete(from)) return;
      server = await send(from);
      has.set(from, server);
    };
    const pull = async (to: Computer) => {
      if (has.get(to) === server) return;
      await arrive(to, server);
      has.set(to, server);
      if (p(await text(to)) !== withoutIds(server.content.data)) unsent.add(to);
    };
    has.set(a, server);
    for (const device of devices) await pull(device);

    const typed = new Map<string, string>([[`${a.id} s0`, "000"]]);
    let count = 0;
    for (let step = 0; step < 60; step++) {
      const device = devices[Math.floor(random() * 4)];
      const what = random();
      if (what < 0.35) {
        const next = String(++count).padStart(3, "0");
        const session = `s${Math.floor(step / (1 + Math.floor(random() * 6)))}`;
        await type(device, session, next, 3);
        if (device !== phone) typed.set(`${device.id} ${session}`, next);
        unsent.add(device);
      } else if (what < 0.6) await push(device);
      else if (what < 0.8) await pull(device);
      else if (device !== phone) await device.sync.run();
    }
    for (let round = 0; round < 3; round++)
      for (const device of devices) {
        await push(device);
        await pull(device);
      }
    await runAll(...all);
    await runAll(...all);

    const list = await texts(a, NOTE);
    // the numbers go up with time
    expect(list).toEqual([...new Set(list)].sort());
    for (const last of typed.values()) expect(list).toContain(last);
    for (const c of all) {
      expect(await texts(c, NOTE)).toEqual(list);
      expect(await c.sync.run()).toMatchObject({
        received: 0,
        removed: 0,
        sent: 0
      });
    }
  }
);

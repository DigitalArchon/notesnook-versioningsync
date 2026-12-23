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

import { expect, test } from "vitest";
import {
  Computer,
  Folder,
  MINUTE,
  NOTE,
  SECOND,
  arrive,
  computer,
  computers,
  ids,
  inFolder,
  onPhone,
  open,
  p,
  pass,
  receive,
  receiveChunk,
  received,
  runAll,
  send,
  texts,
  type,
  useClock
} from "./computers.js";

/**
 * An edit that Notesnook's sync brings can be from a phone, or part of a version
 * another computer makes. Only the latter is dropped, and never a guess.
 */
useClock();

/** Two computers with the same note, both with its first version. */
async function started() {
  const {
    folder,
    all: [a, b]
  } = await computers(2);
  await type(a, "0", "base", 10 * MINUTE);
  const base = await send(a);
  await arrive(b, base);
  await runAll(a, b);
  return { folder, a, b, base };
}
const list = async (c: Computer) =>
  Promise.all(
    (await ids(c)).map(async (id) => {
      const version = await c.db.noteHistory.content(id);
      return `${version?.title}: ${await open(c, version?.data, "password")}`;
    })
  );
const allRows = (c: Computer) => c.db.noteHistory.all(NOTE).items();

test("an edit to a locked note seconds before another computer's stays", async () => {
  const { a, b } = await started();
  await a.db.vault.create("password");
  await a.db.vault.add(NOTE);
  pass(10 * MINUTE);
  const base = await send(a);
  await arrive(b, base);
  await runAll(a, b);
  const data = await b.db
    .storage()
    .encrypt({ password: "password" }, JSON.stringify(p("from the phone")));
  await arrive(b, onPhone(base, { data }));
  pass(SECOND);
  await a.db.vault.save({
    id: NOTE,
    sessionId: "1",
    content: { type: "tiptap", data: p("on the desktop") }
  });
  pass(SECOND);
  await runAll(a, b);
  for (const each of [a, b])
    expect(await list(each)).toEqual([
      "Trip: password: from the phone",
      "Trip: password: on the desktop"
    ]);
});

test.each([
  ["ordinary sync first", true],
  ["history sync first", true],
  ["ordinary sync first", false],
  ["history sync first", false]
])(
  "a phone's edit stays when a computer goes on from it within five minutes: %s, %s",
  async (order, fullerOnA) => {
    const { a, b, base } = await started();
    a.db.options.daFullerHistory = () => fullerOnA;
    const phone = onPhone(base, "base phone");
    await arrive(a, phone);
    await arrive(b, phone);
    pass(MINUTE);
    for (const text of ["all of it", "all of it replaced", "replaced"]) {
      await type(a, "1", text, 10 * SECOND);
      if (order === "ordinary sync first") await arrive(b, await send(a));
      if (order === "ordinary sync first")
        expect(await texts(b, NOTE)).toEqual(["base", text]);
    }
    await a.sync.run();
    await b.sync.run();
    await arrive(b, await send(a));
    await runAll(a, b);
    for (const each of [a, b]) {
      expect(await texts(each, NOTE)).toEqual([
        "base",
        "base phone",
        "replaced"
      ]);
      expect(await each.sync.run()).toMatchObject({
        received: 0,
        removed: 0,
        sent: 0
      });
    }
  }
);

test.each([
  ["before", 0],
  ["before", 6 * MINUTE],
  ["after", 0],
  ["after", 6 * MINUTE]
])(
  "a new title given on a phone is a version, if it arrives %s a computer's own edit",
  async (order, later) => {
    const { a, b, base } = await started();
    const phone = onPhone(base, { title: "Journey" });
    if (order === "before") await arrive(b, phone);
    pass(SECOND + later);
    await type(a, "1", "base, and more");
    await runAll(a, b);
    if (order === "after") await arrive(b, phone);
    await runAll(a, b);
    for (const each of [a, b])
      expect((await list(each)).sort()).toEqual([
        "Journey: base",
        "Trip: base",
        "Trip: base, and more"
      ]);
  }
);

test("a new title given on a computer is on the other once", async () => {
  const { a, b } = await started();
  await a.db.notes.add({ id: NOTE, sessionId: "1", title: "Journey" });
  pass(MINUTE);
  await a.db.notes.pin(true, NOTE); // a later change of the note, but no edit
  await arrive(b, await send(a));
  expect(await list(b)).toEqual(["Trip: base", "Journey: base"]);
  await runAll(a, b);
  for (const each of [a, b]) {
    expect(await list(each)).toEqual(["Trip: base", "Journey: base"]);
    expect(await received(each)).toEqual([]);
  }
});

test("a new title goes with the text it was given to", async () => {
  const { b, base } = await started();
  const text = onPhone(base, "base phone");
  pass(6 * MINUTE);
  await arrive(b, onPhone(text, { title: "Journey" }));
  expect(await list(b)).toEqual([
    "Trip: base",
    "Trip: base phone",
    "Journey: base phone"
  ]);
});

/** b has shown one edit of a phone, and set aside another for it. */
async function setAside() {
  const all = await started();
  const { b, base } = all;
  await arrive(b, onPhone(base, "one"));
  pass(MINUTE);
  await arrive(b, onPhone(base, "two"));
  expect(await texts(b, NOTE)).toEqual(["base", "two"]);
  expect(await allRows(b)).toHaveLength(3);
  return all;
}

test("what is set aside is neither counted nor sent, and goes after a week", async () => {
  const { folder, a, b } = await setAside();
  b.db.options.maxNoteVersions = async () => 2;
  await b.db.noteHistory.cleanup();
  expect(await texts(b, NOTE)).toEqual(["base", "two"]);
  await runAll(a, b);
  expect(await allRows(a)).toHaveLength(2);
  expect(
    (await inFolder(folder)).filter((v) => v.id.includes("_received-"))
  ).toHaveLength(1);
  expect(await allRows(b)).toHaveLength(3);
  pass(8 * 24 * 60 * MINUTE);
  await b.db.noteHistory.cleanup();
  expect(await allRows(b)).toHaveLength(2);
});

test.each(["here", "elsewhere"])(
  "what is set aside goes when a version that has all of it is deleted %s",
  async (where) => {
    const { a, b, base } = await started();
    await arrive(b, onPhone(base, "one"));
    await runAll(a, b);
    pass(MINUTE);
    const two = onPhone(base, "one two");
    for (const each of where === "here" ? [b] : [a, b]) await arrive(each, two);
    expect(await allRows(b)).toHaveLength(3);
    const on = where === "here" ? b : a;
    await on.db.noteHistory.remove((await received(on))[0]);
    await runAll(a, b);
    await runAll(a, b);
    for (const each of [a, b]) expect(await allRows(each)).toHaveLength(1);
  }
);

test("another text set aside is shown once the version it was set aside for is deleted", async () => {
  const { a, b } = await setAside();
  await b.db.noteHistory.remove((await received(b))[0]);
  expect(await texts(b, NOTE)).toEqual(["base", "one"]);
  await runAll(a, b);
  for (const each of [a, b])
    expect(await texts(each, NOTE)).toEqual(["base", "one"]);
  // and can be deleted too
  await a.db.noteHistory.remove((await received(a))[0]);
  await runAll(a, b);
  for (const each of [a, b]) expect(await allRows(each)).toHaveLength(1);
});

test("deleting one text of five minutes leaves another there that wasn't shown", async () => {
  const { a, b, base } = await started();
  const phone = onPhone(base, "phone");
  for (const each of [a, b]) await arrive(each, phone);
  await runAll(a, b);
  pass(SECOND);
  // shown on b, and what the phone wrote set aside, until a's version comes
  await type(a, "1", "laptop", SECOND);
  await arrive(b, await send(a));
  expect(await texts(b, NOTE)).toEqual(["base", "laptop"]);
  await b.db.noteHistory.remove((await received(b))[0]);
  await runAll(b, a);
  await runAll(a, b);
  for (const each of [a, b])
    expect(await texts(each, NOTE)).toEqual(["base", "phone", "laptop"]);
});

test("what is set aside of a note locked elsewhere is readable no more", async () => {
  for (const through of ["ordinary sync", "history sync"]) {
    const { a, b } = await setAside();
    await a.db.vault.create("password");
    await a.db.vault.add(NOTE);
    pass(SECOND);
    if (through === "ordinary sync") await arrive(b, await send(a));
    else await runAll(a, b);
    expect(await allRows(b)).toEqual([]);
  }
});

test("there is a limit to what is set aside, and typing on goes first", async () => {
  const { a, b, base } = await started();
  await arrive(b, onPhone(base, "something else"));
  let text = "";
  for (let i = 0; i < 30; i++) {
    pass(5 * SECOND);
    text += ` word${i}`;
    await type(a, "1", text, SECOND);
    await arrive(b, await send(a));
  }
  expect((await allRows(b)).length).toBeLessThanOrEqual(12);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["base", "something else", text]);
});

test.each([1, 2, 3, 4, 5, 6, 87, 91])(
  "of a phone's edits and new titles exactly the last of each five minutes stay (%i)",
  async (seed) => {
    let state = seed * 104729;
    const random = () =>
      (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const { all } = await computers(3);
    const phone = await computer(new Folder(), "phonephone");
    const devices = [...all, phone];
    await type(all[0], "s0", "0", MINUTE);
    let server = await send(all[0]);
    for (const device of devices) await arrive(device, server);

    /** The last state of each version made on a computer. */
    const made = new Map([["computera s0", "Trip: 0"]]);
    /** The dates of the phone's edits, and those a computer has got. */
    const byPhone = new Set<number>();
    const got = new Set<number>();
    const pull = async (to: Computer) => {
      const [note, content] = [
        (await to.db.notes.note(NOTE))!,
        (await to.db.content.findByNoteId(NOTE))!
      ];
      await arrive(to, server);
      if (to === phone) return;
      // what a computer has already is no edit to it
      for (const [date, isNew] of [
        [server.note.dateEdited, note.title !== server.note.title],
        [server.content.dateEdited, content.data !== server.content.data]
      ])
        if (isNew && byPhone.has(date)) got.add(date);
    };
    // each edits what is the latest, as conflicts are another matter
    for (let step = 0; step < 50; step++) {
      const device = devices[Math.floor(random() * 4)];
      const what = random();
      if (what < 0.5) {
        await pull(device);
        const title = random() < 0.3 ? `T${step}` : "";
        const text = p(String(step + 1));
        const session = `s${Math.floor(Date.now() / (4 * MINUTE))}`;
        await device.db.notes.add({
          id: NOTE,
          sessionId: session,
          ...(title ? { title } : { content: { type: "tiptap", data: text } })
        });
        server = await send(device);
        if (device === phone) byPhone.add(server.note.dateEdited);
        else {
          const [last] = (await list(device)).slice(-1);
          made.set(`${device.id} ${session}`, last);
        }
      } else if (what < 0.75) await pull(device);
      else if (device !== phone) await device.sync.run();
      pass(1 + Math.floor(random() * 90 * SECOND));
    }
    for (const c of all) await pull(c);
    await runAll(...all);
    await runAll(...all);

    const last = new Map<number, number>();
    for (const date of [...got].sort())
      last.set(Math.floor(date / (5 * MINUTE)), date);
    for (const c of all) {
      const rows = await c.db.noteHistory.get(NOTE).items();
      const isReceived = (id: string) => id.includes("_received-");
      expect(
        rows
          .filter((v) => isReceived(v.id))
          .map((v) => v.dateModified)
          .sort()
      ).toEqual([...last.values()]);
      expect(rows.filter((v) => !isReceived(v.id))).toHaveLength(made.size);
      expect(await list(c)).toEqual(await list(all[0]));
      for (const version of made.values())
        expect(await list(c)).toContain(version);
      expect(await c.sync.run()).toMatchObject({
        received: 0,
        removed: 0,
        sent: 0
      });
    }
  }
);

test("versions from before history sync was on are there once, however long ago", async () => {
  const {
    all: [a, b]
  } = await computers(2);
  for (const { db } of [a, b]) db.options.daSyncHistory = () => false;
  await type(a, "0", "base", 13 * MINUTE);
  await arrive(b, await send(a));
  // the first two are before the end of five minutes, the others after it
  for (const text of ["one", "one two", "all of it", "else"]) {
    await type(a, "1", text, 90 * SECOND);
    await arrive(b, await send(a));
  }
  expect((await received(b)).length).toBeGreaterThan(1);
  pass(40 * 24 * 60 * MINUTE);
  await a.db.noteHistory.cleanup();

  for (const { db } of [a, b]) db.options.daSyncHistory = () => true;
  await runAll(a, b);
  for (const each of [a, b])
    expect(await texts(each, NOTE)).toEqual(["base", "else"]);
});

test("an edit sent while the next one is saved is known as part of its version", async () => {
  const { a, b } = await started();
  await type(a, "1", "one", 0);
  const { collection } = a.db.content;
  const { unsynced } = collection;
  collection.unsynced = async function* (...args) {
    collection.unsynced = unsynced;
    for await (const chunk of unsynced.apply(collection, args)) {
      pass(SECOND);
      await type(a, "1", "one two", SECOND);
      yield chunk;
    }
  };
  // read before that
  const sent = await send(a);
  expect(sent.content.data).toContain("one<");
  pass(MINUTE);
  for (const text of ["three", "four"]) {
    await type(a, "1", text, 20 * SECOND);
    await send(a);
  }
  await arrive(b, sent);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["base", "four"]);
});

test("a deleted version takes no later edit of its five minutes along", async () => {
  for (const isHeard of [true, false]) {
    const { a, b, base } = await started();
    const one = onPhone(base, "one");
    for (const each of [a, b]) await arrive(each, one);
    await runAll(a, b);
    await a.db.noteHistory.remove((await received(a))[0]);
    pass(SECOND);
    if (isHeard) await runAll(a, b);
    pass(MINUTE);
    const two = onPhone(base, "two");
    for (const each of [a, b]) await arrive(each, two);
    await runAll(a, b);
    await runAll(a, b);
    for (const each of [a, b])
      expect(await texts(each, NOTE)).toEqual(["base", "two"]);
  }
});

test("a version deleted while it is written to is there again with what follows", async () => {
  const { a, b } = await started();
  await type(a, "1", "one");
  await runAll(a, b);
  await b.db.noteHistory.remove(`${NOTE}_from-computera-1`);
  pass(SECOND);
  await runAll(b, a);
  expect(await texts(a, NOTE)).toEqual(["base"]);
  await type(a, "1", "one two");
  await runAll(a, b);
  await runAll(a, b);
  for (const each of [a, b])
    expect(await texts(each, NOTE)).toEqual(["base", "one two"]);
});

test("a version goes to the others with the title that came right after its text", async () => {
  const { a, b, base } = await started();
  const { note, content } = onPhone(base, { text: "phone", title: "Journey" });
  await receiveChunk(b, "content", { ...content, synced: undefined });
  await runAll(b, a);
  await receive(b, "note", { ...note, synced: undefined });
  await runAll(b, a);
  for (const each of [a, b])
    expect(await list(each)).toEqual(["Trip: base", "Journey: phone"]);
});

test("different edits of the same moment survive on all computers", async () => {
  const { a, b, base } = await started();
  await arrive(a, onPhone(base, "phone"));
  await arrive(b, onPhone(base, "tablet"));
  await runAll(a, b);
  await runAll(a, b);
  for (const peer of [a, b])
    expect((await list(peer)).sort()).toEqual([
      "Trip: base",
      "Trip: phone",
      "Trip: tablet"
    ]);
  expect(await b.sync.run()).toMatchObject({
    received: 0,
    removed: 0,
    sent: 0
  });
});

test("edits of the same moment are there once each, however many computers got them", async () => {
  const {
    all: [a, b, c]
  } = await computers(3);
  await type(a, "0", "base", 10 * MINUTE);
  const base = await send(a);
  for (const each of [b, c]) await arrive(each, base);
  await runAll(a, b, c);
  await arrive(a, onPhone(base, "phone"));
  for (const each of [b, c]) await arrive(each, onPhone(base, "tablet"));
  await runAll(a, b, c);
  await runAll(a, b, c);
  for (const each of [a, b, c])
    expect((await list(each)).sort()).toEqual([
      "Trip: base",
      "Trip: phone",
      "Trip: tablet"
    ]);
});

test("a received version stays one when two computers change the vault's password apart", async () => {
  const { a, b } = await started();
  await a.db.vault.create("password");
  await a.db.vault.add(NOTE);
  pass(10 * MINUTE);
  const base = await send(a);
  await arrive(b, base);
  const vault = JSON.parse(JSON.stringify(await a.db.vaults.default()));
  await receive(b, "vault" as any, vault);
  await runAll(a, b);
  const data = await b.db
    .storage()
    .encrypt({ password: "password" }, JSON.stringify(p("from the phone")));
  const edit = onPhone(base, { data });
  for (const each of [a, b]) await arrive(each, edit);
  await runAll(a, b);
  for (const each of [a, b]) {
    pass(10 * MINUTE);
    await each.db.vault.changePassword("password", "new");
  }
  for (let i = 0; i < 3; i++) await runAll(a, b);
  // and one that each made as it changed the password
  for (const each of [a, b]) {
    expect(await received(each)).toHaveLength(1);
    expect(await list(each)).toHaveLength(3);
  }
});

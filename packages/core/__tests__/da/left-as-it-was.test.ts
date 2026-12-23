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
import { ReceivedHistory } from "../../src/da/received-history.js";
import {
  ProfileValue,
  mergeAccess,
  profilesOf
} from "../../src/da/access-rules.js";
import {
  Computer,
  MINUTE,
  NOTE,
  SECOND,
  arrive,
  computers,
  inFolder,
  onPhone,
  p,
  pass,
  receive,
  receiveChunk,
  runAll,
  send,
  texts,
  type,
  useClock
} from "./computers.js";

useClock();

const text = async ({ db }: Computer) =>
  String((await db.content.findByNoteId(NOTE))?.data).replace(/<[^>]*>/g, "");

test.each(["edited", "put in the trash", "deleted"])(
  "a note that doesn't sync stays as it is, though it is %s on a computer that hasn't heard",
  async (how) => {
    const {
      folder,
      all: [a, b]
    } = await computers(2);
    await type(a, "s1", "shared", MINUTE);
    const shared = await send(a);
    await a.db.notes.localOnly(true, NOTE);
    pass(MINUTE);
    await type(a, "s2", "private", MINUTE);

    const theirs = onPhone(shared, "shared and edited");
    if (how === "edited") await arrive(a, theirs);
    else
      await receive(
        a,
        "note",
        how === "deleted"
          ? { id: NOTE, deleted: true, dateModified: Date.now() }
          : { ...theirs.note, type: "trash", itemType: "note" }
      );

    const note = await a.db.notes.note(NOTE);
    expect(note).toMatchObject({ type: "note", localOnly: true });
    expect(note?.headline).toBe("private");
    expect(await text(a)).toBe("private");
    await type(a, "s3", "more private", MINUTE);
    await runAll(a, b);
    expect(JSON.stringify(await inFolder(folder))).not.toMatch("private");

    // until it is shared again
    await a.db.notes.localOnly(false, NOTE);
    pass(MINUTE);
    const again = onPhone(await send(a), "edited once more");
    await arrive(a, again);
    expect(await text(a)).toBe("edited once more");
  }
);

test("a phone's edit a moment older than the one here is a version", async () => {
  const {
    all: [a]
  } = await computers(1);
  await type(a, "s1", "start", MINUTE);
  const phone = onPhone(await send(a), "typed on the phone");
  pass(SECOND);
  await type(a, "s2", "typed here", 100);
  for (let i = 0; i < 2; i++) {
    await arrive(a, phone);
    expect(await text(a)).toBe("typed here");
    expect((await texts(a, NOTE)).sort()).toEqual([
      "start",
      "typed here",
      "typed on the phone"
    ]);
  }
});

test.each([true, false])(
  "a note locked elsewhere has no readable versions, though the app ended in the middle (still locked: %s)",
  async (isLocked) => {
    const {
      all: [a]
    } = await computers(1);
    await type(a, "s1", "secret", MINUTE);
    const server = await send(a);
    const data = await a.db
      .storage()
      .encrypt({ password: "pw" }, JSON.stringify(p("secret")));
    const phone = onPhone(server, { data });
    await receiveChunk(a, "content", { ...phone.content, locked: true });
    expect(await texts(a, NOTE)).toEqual(["secret"]);

    (a.db.syncer.sync as any).receivedHistory = new ReceivedHistory(a.db);
    if (!isLocked) {
      await a.db.content.collection.update([phone.content.id], {
        locked: false,
        data: p("secret") as any
      });
      await type(a, "s2", "no secret any more", MINUTE);
    }
    await receive(a, "note", phone.note);
    expect((await texts(a, NOTE)).includes("secret")).toBe(!isLocked);
    expect(await a.db.kv().read("daHistoryToClear")).toBeUndefined();
  }
);

test("a note opened with an earlier vault password has what was typed last", async () => {
  const {
    all: [a]
  } = await computers(1);
  const { vault } = a.db;
  const save = (words: string) =>
    vault.save({
      id: NOTE,
      sessionId: `${Date.now()}`,
      content: { type: "tiptap", data: p(words) }
    });
  await type(a, "s1", "start", MINUTE);
  await vault.create("old");
  await vault.add(NOTE);
  await vault.changePassword("old", "new");
  const server = await send(a);
  pass(MINUTE);
  // a phone that hasn't heard of the new password
  const data = await a.db
    .storage()
    .encrypt({ password: "old" }, JSON.stringify(p("from the phone")));
  await arrive(a, onPhone(server, { data }));
  pass(MINUTE);
  await expect(save("typed here")).rejects.toThrow();

  pass(MINUTE);
  const opened = await vault.open(NOTE, "old");
  expect(opened?.content?.data).toMatch("typed here");

  // the same while the vault itself is locked, and the edit still waits
  pass(MINUTE);
  const older = await a.db
    .storage()
    .encrypt({ password: "old" }, JSON.stringify(p("from the phone again")));
  await arrive(a, onPhone(await send(a), { data: older }));
  pass(MINUTE);
  await expect(save("typed here again")).rejects.toThrow();
  await vault.lock();
  const again = await vault.open(NOTE, "old");
  expect(vault.hasKeptEdit(NOTE)).toBe(true);
  expect(again?.content?.data).toMatch("typed here again");
});

test("a version stored compressed by an earlier Notesnook reads the same elsewhere", async () => {
  const {
    all: [a, b]
  } = await computers(2);
  await type(a, "s1", "an old version", MINUTE);
  const data = await (await a.db.compressor()).compress(p("an old version"));
  await a.db
    .sql()
    .updateTable("sessioncontent")
    .set({ data, compressed: true } as any)
    .execute();
  expect(await texts(a, NOTE)).toEqual(["an old version"]);
  await runAll(a, b);
  expect(await texts(b, NOTE)).toEqual(["an old version"]);
});

test("a profile that was taken away doesn't come back wider unasked", () => {
  const profile: ProfileValue = {
    name: "AI",
    everything: "none",
    askFirst: true
  };
  const wide = { ...profile, everything: "write", askFirst: false };
  const record = (clock: number, value: unknown) => ({
    key: "p/x",
    value,
    clock,
    by: "another"
  });
  let here = mergeAccess({ records: {}, pending: {} }, [record(1, profile)]);
  here = mergeAccess(here, [record(2, null)]);
  expect(profilesOf(here)).toEqual([]);
  here = mergeAccess(here, [record(3, wide)]);
  expect(profilesOf(here)).toEqual([]);
  expect(Object.keys(here.pending)).toEqual(["p/x"]);
});

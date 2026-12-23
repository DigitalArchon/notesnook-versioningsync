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
  MINUTE,
  NOTE,
  SECOND,
  arrive,
  computers,
  look,
  open,
  p,
  pass,
  receiveChunk,
  runAll,
  send,
  texts,
  type,
  useClock,
  write
} from "./computers.js";

useClock();

const text = async ({ db }: Computer) =>
  String((await db.content.findByNoteId(NOTE))?.data).replace(/<[^>]*>/g, "");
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

/** The note's text with the password that opens it, and whether it is in the vault. */
async function inVault(c: Computer, ...passwords: string[]) {
  const { data, locked } = (await c.db.content.findByNoteId(NOTE))!;
  const vault = (await c.db.vaults.default())!;
  return {
    locked: !!locked,
    text: await open(c, data, ...passwords),
    isInVault: await c.db.relations.from(vault, "note").has(NOTE)
  };
}
const edit = async (c: Computer, session: string, text: string) => {
  await c.db.vault.save({
    id: NOTE,
    sessionId: session,
    content: { type: "tiptap", data: p(text) }
  });
  pass(SECOND);
};

test.each(["shown", "stored"])(
  "restoring a readable version leaves a note locked that another device has locked (%s)",
  async (which) => {
    const {
      all: [a, b]
    } = await computers(2, false);
    await type(a, "1", "readable");
    await arrive(b, await send(a));
    await runAll(a, b);
    const id = `${NOTE}_from-computera-1`;
    const shown = which === "shown" ? await look(b, id) : undefined;
    await a.db.vault.create("password");
    await a.db.vault.add(NOTE);
    pass(MINUTE);
    await edit(a, "2", "locked");
    // a stored one is there only until the fetch that brings the lock ends
    const sent = await send(a);
    if (which === "shown") await arrive(b, sent);
    else
      await receiveChunk(b, "content", { ...sent.content, synced: undefined });
    expect(!!(await b.db.noteHistory.session(id))).toBe(which === "stored");
    const [vault] = await a.db.vaults.all.items();
    await b.db.vaults.collection.put([JSON.parse(JSON.stringify(vault))]);

    await expect(b.db.noteHistory.restore(id, shown)).rejects.toThrow(
      "ERR_VAULT_LOCKED"
    );
    expect(await inVault(b, "password")).toMatchObject({
      locked: true,
      text: "password: locked"
    });
    await b.db.vault.unlock("password");
    expect(await inVault(b, "password")).toMatchObject({
      text: "password: locked"
    });
    await b.db.noteHistory.restore(id, shown);
    expect(await inVault(b, "password")).toEqual({
      locked: true,
      text: "password: readable",
      isInVault: true
    });
  }
);

test("restoring puts no readable text into a note locked since", async () => {
  const {
    all: [a]
  } = await computers(1, false);
  await type(a, "1", "secret");
  const id = `${NOTE}_1`;
  const shown = await look(a, id);
  await a.db.vault.create("password");
  await a.db.vault.add(NOTE);
  await edit(a, "2", "other");
  await a.db.noteHistory.restore(id, shown);
  expect(await inVault(a, "password")).toEqual({
    locked: true,
    text: "password: secret",
    isInVault: true
  });
  for (const { id } of await a.db.noteHistory.get(NOTE).items())
    expect((await a.db.noteHistory.content(id))?.data).toHaveProperty("cipher");
});

test("what is restored gets the password the vault has now, or isn't restored", async () => {
  const {
    all: [a]
  } = await computers(1);
  await type(a, "0", "base");
  await a.db.vault.create("old");
  await a.db.vault.add(NOTE);
  pass(MINUTE);
  await edit(a, "1", "one");
  const id = `${NOTE}_1`;
  const shown = await look(a, id);
  await edit(a, "1", "two");
  await a.db.vault.changePassword("old", "new");
  pass(SECOND);

  // what is open is still encrypted with the old password
  await expect(a.db.noteHistory.restore(id, shown)).rejects.toThrow(
    "doesn't open"
  );
  expect((await inVault(a, "old", "new")).text).toBe("new: two");
  // unlocked in the view, its text is known
  const decrypted = await a.db.vault.decryptContent(shown as any, "old");
  await a.db.noteHistory.restore(id, { ...shown, decrypted });
  expect((await inVault(a, "old", "new")).text).toBe("new: one");
  // and one opened after the change needs no more than an open vault
  await a.db.noteHistory.restore(id, await look(a, id));
  expect((await inVault(a, "old", "new")).text).toBe("new: two");
  await a.db.vault.lock();
  await expect(a.db.noteHistory.restore(id, await look(a, id))).rejects.toThrow(
    "ERR_VAULT_LOCKED"
  );
});

test("restoring an encrypted version leaves a note unlocked that was unlocked for good", async () => {
  const {
    all: [a]
  } = await computers(1);
  await type(a, "0", "base");
  await a.db.vault.create("old");
  await a.db.vault.add(NOTE);
  pass(MINUTE);
  await edit(a, "1", "once locked");
  await a.db.vault.remove(NOTE, "old");
  pass(MINUTE);
  await a.db.noteHistory.restore(`${NOTE}_1`, await look(a, `${NOTE}_1`));
  expect(await inVault(a, "old")).toEqual({
    locked: false,
    text: "once locked",
    isInVault: false
  });
  expect(await texts(a, NOTE)).toContain("once locked");
});

test("a version that couldn't be restored isn't put into the note later", async () => {
  const {
    all: [a]
  } = await computers(1);
  await type(a, "0", "base");
  await a.db.vault.create("old");
  await a.db.vault.add(NOTE);
  pass(MINUTE);
  await edit(a, "1", "one");
  pass(MINUTE);
  await edit(a, "2", "two");
  const shown = await look(a, `${NOTE}_1`);
  const decrypted = await a.db.vault.decryptContent(shown as any);
  const restore = () =>
    a.db.noteHistory.restore(`${NOTE}_1`, { ...shown, decrypted });

  // the text of a new password is here, the vault isn't yet
  const content = (await a.db.content.findByNoteId(NOTE))!;
  const data = await a.db
    .storage()
    .encrypt({ password: "new" }, JSON.stringify(p("two")));
  const date = { dateModified: Date.now(), dateEdited: Date.now() };
  await a.db.content.collection.put([{ ...content, ...date, data } as any]);
  await expect(restore()).rejects.toThrow("ERR_OTHER_PASSWORD");
  const key = await a.db
    .storage()
    .encrypt({ password: "new" }, "svvaads1212#2123");
  const vault = (await a.db.vaults.default())!;
  await a.db.vaults.collection.put([{ ...vault, key }]);
  await expect(restore()).rejects.toThrow("ERR_VAULT_LOCKED");

  await a.db.vault.unlock("new");
  expect((await inVault(a, "old", "new")).text).toBe("new: two");
  await restore();
  expect((await inVault(a, "old", "new")).text).toBe("new: one");
});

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

import { vi } from "vitest";
import { createTestDatabase, delay } from "../utils/index.js";
import { HistorySync, HistoryTransport } from "../../src/da/history-sync.js";
import {
  accountFolder,
  derivePackKey,
  openPack
} from "../../src/da/history-pack.js";
import { CURRENT_DATABASE_VERSION } from "../../src/common.js";
import { KEY_VERSION } from "../../src/api/sync/types.js";
import type Database from "../../src/api/index.js";

export const USER = { id: "user-1", email: "someone@example.com" };
export const KEY = {
  key: "bm90IGEgcmVhbCBrZXksIG9ubHkgZm9yIHRlc3Rz",
  salt: "c2FsdA=="
};
export const p = (text: string) => `<p>${text}</p>`;

/** A folder kept the same on every computer, as DA Drive or Syncthing would. */
export class Folder {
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

export async function computer(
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
export type Computer = Awaited<ReturnType<typeof computer>>;

export async function write(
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
export async function texts({ db }: Computer, noteId: string) {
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
export async function receive(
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
export async function sendNote(from: Computer, to: Computer, id: string) {
  const note = (await from.db.notes.collection.records([id]))[id] as any;
  const { dateModified } = note;
  await receive(
    to,
    "note",
    note.localOnly ? { id, deleted: true, dateModified } : { ...note }
  );
}
/** All versions in the folder: whose pack they are in, and what is in them. */
export async function inFolder(folder: Folder) {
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
export const runAll = async (...computers: Computer[]) => {
  for (let round = 0; round < 2; round++)
    for (const c of computers) await c.sync.run();
};
export const NOTE = "6b2aaa23f61b0dca8d9d3ed3";
export const OTHER = "6b2aaa23f61b0dca8d9d3ed4";

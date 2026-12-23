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

import { afterEach, beforeEach, vi } from "vitest";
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
  db.options.daSyncHistory = () => true;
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
  c: Computer,
  type: "note" | "content",
  ...items: any[]
) {
  await receiveChunk(c, type, ...items);
  await (c.db.syncer.sync as any).receivedHistory.finish();
}
/** A part of what it brings: more is still to come. */
export async function receiveChunk(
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

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const pass = (time: number) => vi.setSystemTime(Date.now() + time);
/** The clock only moves when told to. */
export function useClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // the start of five minutes for which there is one received version
    vi.setSystemTime(Math.ceil(Date.now() / (5 * MINUTE)) * 5 * MINUTE);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

export async function computers(count: number, fuller = true) {
  const folder = new Folder();
  const ids = ["computera", "computerb", "computerc"].slice(0, count);
  const all = await Promise.all(ids.map((id) => computer(folder, id)));
  for (const { db } of all) db.options.daFullerHistory = () => fuller;
  return { folder, all };
}

/** Types on a computer, as one version of its editor. */
export async function type(
  c: Computer,
  session: string,
  text: string,
  time = SECOND
) {
  await write(c, NOTE, session, text);
  pass(time);
}

/** The note as Notesnook's server gets it, and passes it on. */
export async function send({ db }: Computer) {
  const note = (await db.notes.collection.records([NOTE]))[NOTE] as any;
  const stored = await db.content.collection.records([note.contentId]);
  await collect(db);
  return JSON.parse(JSON.stringify({ note, content: stored[note.contentId] }));
}
/** Ordinary sync going through all it has to send. */
async function collect(db: Database) {
  const encrypt = vi
    .spyOn(db.storage(), "encryptMulti")
    .mockImplementation(async (_, items) => items.map(() => ({} as any)));
  const { collector } = db.syncer.sync;
  for await (const chunk of collector.collect(100))
    if (!chunk.count) throw new Error("There is nothing in this chunk.");
  encrypt.mockRestore();
}
export async function arrive(to: Computer, { note, content }: any) {
  await receiveChunk(to, "content", { ...content, synced: undefined });
  await receive(to, "note", { ...note, synced: undefined });
}
/** What a phone makes of the note now: with another text, or a new title. */
export function onPhone(
  { note, content }: any,
  change: string | { text?: string; title?: string; data?: unknown }
) {
  const date = { dateEdited: Date.now(), dateModified: Date.now() };
  const {
    text,
    title,
    data = text && p(text)
  } = typeof change === "string" ? ({ text: change } as any) : change;
  return {
    note: { ...note, ...date, ...(title ? { title } : {}) },
    content: { ...content, ...(data ? { ...date, data } : {}) }
  };
}
export const ids = async ({ db }: Computer) =>
  (
    await db.noteHistory.get(NOTE).items(undefined, {
      sortBy: "dateModified",
      sortDirection: "asc"
    })
  ).map((v) => v.id);
export const received = async (c: Computer) =>
  (await ids(c)).filter((id) => id.includes("_received-"));
/** A version, as it is when opened to look at. */
export async function look({ db }: Computer, id: string) {
  const session = (await db.noteHistory.session(id))!;
  const { data, type, title } = (await db.noteHistory.content(id))!;
  const { noteId, dateModified } = session;
  return { data, type, title, noteId, dateModified } as Required<
    NonNullable<Parameters<typeof db.noteHistory.restore>[1]>
  >;
}
/** Its text, title and vault password, if it needs one. */
export async function open(
  { db }: Computer,
  data: any,
  ...passwords: string[]
) {
  const strip = (html: unknown) => String(html).replace(/<[^>]*>/g, "");
  if (!data?.cipher) return strip(data);
  for (const password of passwords)
    try {
      const text = await db.storage().decrypt({ password }, data);
      return `${password}: ${strip(JSON.parse(text))}`;
    } catch {
      // not this one
    }
  return "doesn't open";
}

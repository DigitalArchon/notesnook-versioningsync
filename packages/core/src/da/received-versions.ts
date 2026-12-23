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

import type Database from "../api/index.js";
import {
  ContentItem,
  ContentType,
  HistorySession,
  SessionContentItem
} from "../types.js";
import { isCipher } from "../utils/crypto.js";
import { makeId, makeSessionContentId } from "../utils/id.js";
import { isOnlyAddedTo, parse, withoutBlockIds } from "./version-text.js";

const RECEIVED = "_received-";
/** As long as Notesnook's own editor goes on writing to one version. */
const PERIOD = 5 * 60 * 1000;
const SET_ASIDE = /_received-\d+-\d+$/;
export const SET_ASIDE_LIKE = "%_received-%-%";
/** For how long, and how many or how much of them, for each version. */
const KEPT = 7 * 24 * 60 * 60 * 1000;
const MOST = 10;
const MOST_LENGTH = 4 * 1024 * 1024;

/**
 * A received version: an edit made on a phone, or on a computer this one gets
 * no history from. There is one for each five minutes, and its ID comes from
 * the time of the edit, so computers that received it make the same version.
 *
 * What a later edit of the same five minutes replaces isn't lost at once, with
 * history sync on: the later one can turn out to be part of a version that
 * another computer made, and is dropped then. Until it is known, the earlier
 * one is set aside: a row like any other, so that locking, deleting and a new
 * vault password treat it as one, but never shown, counted or sent.
 */
export type ReceivedVersion = {
  noteId: string;
  date: number;
  data: ContentItem["data"];
  type: ContentType;
  title: string;
  locked: boolean;
};

/** Whether a version came from another device, not from this one's editor. */
export function isReceivedSession(sessionId: string) {
  return sessionId.includes(RECEIVED);
}

export const isSetAside = (sessionId: string) => SET_ASIDE.test(sessionId);

export const receivedId = (noteId: string, date: number) =>
  `${noteId}${RECEIVED}${Math.floor(date / PERIOD) * PERIOD}`;

/**
 * For an edit another device made at the very same millisecond as the one that
 * is the version of its five minutes: an ID between those of two such versions,
 * from what is in it, and so the same on every computer.
 */
export function besideReceived({ noteId, date, title, data }: ReceivedVersion) {
  const text = isCipher(data) ? data.cipher : withoutBlockIds(data);
  const hash = makeId(JSON.stringify([date, title, text])).slice(0, 8);
  const offset = 1 + (parseInt(hash, 16) % (PERIOD - 1));
  return `${noteId}${RECEIVED}${Math.floor(date / PERIOD) * PERIOD + offset}`;
}

/** The first and last ID, neither included, of what is set aside for one. */
export const setAsideFor = (id: string) => [`${id}-`, `${id}.`] as const;

type Revision = { revision: number; local: boolean };
/** How often versions were encrypted again. That belongs to the text, not the ID. */
export class Revisions {
  private changed = false;
  private constructor(private readonly all: Record<string, Revision>) {}
  static async load(db: Database) {
    return new Revisions((await db.kv().read("daHistoryRevisions")) || {});
  }
  of(id: string) {
    return this.all[id]?.revision || 0;
  }
  set(id: string, revision: Revision | undefined) {
    if (!revision && !this.all[id]) return;
    if (revision) this.all[id] = revision;
    else delete this.all[id];
    this.changed = true;
  }
  copy(from: string, to: string) {
    this.set(to, this.all[from]);
  }
  move(from: string, to: string) {
    this.copy(from, to);
    this.set(from, undefined);
  }
  async save(db: Database) {
    if (this.changed) await db.kv().write("daHistoryRevisions", this.all);
  }
}

/** Under which ID the edit of this date is here, be it set aside. */
export async function findReceived(db: Database, id: string, date: number) {
  const history = db.noteHistory.collection;
  if ((await history.get(id))?.dateModified === date) return id;
  const aside = `${id}-${date}`;
  return (await history.exists(aside)) ? aside : undefined;
}

export async function writeReceived(
  tx: Database,
  id: string,
  { noteId, date, data, type, title, locked }: ReceivedVersion
) {
  const common = {
    // of one set aside, since when it is
    dateCreated: isSetAside(id) ? Date.now() : date,
    dateModified: date,
    localOnly: true as const,
    locked
  };
  const session: HistorySession = {
    ...common,
    type: "session",
    id,
    sessionContentId: makeSessionContentId(id),
    noteId
  };
  const content: SessionContentItem = {
    ...common,
    type: "sessioncontent",
    id: session.sessionContentId,
    data,
    contentType: type,
    title,
    compressed: false
  };
  // put() keeps the dates as they are, unlike upsert()
  await tx.noteHistory.sessionContent.collection.put([content]);
  await tx.noteHistory.collection.put([session]);
}

/**
 * Puts an edit in its place among those of its five minutes: the latest is the
 * version. Returns the ID it now has, or nothing if there was no use for it.
 */
export async function placeReceived(
  tx: Database,
  revisions: Revisions,
  id: string,
  version: ReceivedVersion
) {
  const existing = await tx.noteHistory.collection.get(id);
  const isLatest = !existing || existing.dateModified < version.date;
  const setsAside = !!tx.options.daSyncHistory?.();
  if (!isLatest && !setsAside) return;
  if (isLatest) {
    if (existing && setsAside)
      await moveReceived(tx, revisions, id, `${id}-${existing.dateModified}`);
    revisions.set(id, undefined);
    await writeReceived(tx, id, version);
  } else await writeReceived(tx, `${id}-${version.date}`, version);
  if (existing) await thin(tx, revisions, id);
  return isLatest ? id : `${id}-${version.date}`;
}

export async function readReceived(
  db: Database,
  id: string
): Promise<ReceivedVersion | undefined> {
  const session = await db.noteHistory.collection.get(id);
  const content = await db.noteHistory.sessionContent.collection.get(
    makeSessionContentId(id)
  );
  if (!session || !content) return;
  return {
    noteId: session.noteId,
    date: session.dateModified,
    data: parse(content.data) as ContentItem["data"],
    type: content.contentType,
    title: content.title || "",
    locked: !!content.locked
  };
}

export async function moveReceived(
  tx: Database,
  revisions: Revisions,
  from: string,
  to: string
) {
  const version = await readReceived(tx, from);
  await deleteReceived(tx, from);
  if (!version) return;
  await writeReceived(tx, to, version);
  revisions.move(from, to);
}

/** Not through noteHistory.remove(), which tells the other computers. */
export async function deleteReceived(tx: Database, ...ids: string[]) {
  await tx.noteHistory.collection.delete(ids);
  await tx.noteHistory.sessionContent.collection.delete(
    ids.map(makeSessionContentId)
  );
}

/** What is set aside for a version, oldest first. */
export async function allSetAside(db: Database, id: string) {
  const [after, before] = setAsideFor(id);
  return await db
    .sql()
    .selectFrom("notehistory")
    .where("id", ">", after)
    .where("id", "<", before)
    .orderBy("dateModified")
    .select(["id"])
    .execute();
}

/** Whether a version has all of an earlier one, as when someone went on typing. */
export const isPartOf = (earlier: ReceivedVersion, version: ReceivedVersion) =>
  earlier.title === version.title &&
  !isCipher(earlier.data) &&
  !isCipher(version.data) &&
  isOnlyAddedTo(earlier.data, version.data);

/**
 * Of too many, first goes one that the next has all of, as when someone goes on
 * typing; and of those, the one with the least time to the next.
 */
async function thin(tx: Database, revisions: Revisions, id: string) {
  const ids = [...(await allSetAside(tx, id)).map((row) => row.id), id];
  const size = async () => {
    const { length } = await tx
      .sql()
      .selectFrom("sessioncontent")
      .where("id", "in", ids.slice(0, -1).map(makeSessionContentId))
      .select((eb) =>
        eb.fn.sum<number>(eb.fn<number>("length", ["data"])).as("length")
      )
      .executeTakeFirstOrThrow();
    return length || 0;
  };
  while (
    ids.length - 1 > MOST ||
    (ids.length > 2 && (await size()) > MOST_LENGTH)
  ) {
    const versions = await Promise.all(ids.map((id) => readReceived(tx, id)));
    const choices = versions.slice(0, -1).map((version, i) => {
      const next = versions[i + 1];
      return {
        id: ids[i],
        time: (next?.date || 0) - (version?.date || 0),
        isInNext: !version || (!!next && isPartOf(version, next))
      };
    });
    const inNext = choices.filter((choice) => choice.isInNext);
    const [least] = (inNext.length ? inNext : choices).sort(
      (a, b) => a.time - b.time
    );
    await deleteReceived(tx, least.id);
    revisions.set(least.id, undefined);
    ids.splice(ids.indexOf(least.id), 1);
  }
}

/** Lets go of what was set aside long enough ago for every computer to be heard. */
export async function tidySetAside(tx: Database) {
  const old = await tx
    .sql()
    .selectFrom("notehistory")
    .where("id", "like", SET_ASIDE_LIKE)
    .where("dateCreated", "<", Date.now() - KEPT)
    .select("id")
    .execute();
  await deleteReceived(tx, ...old.map((row) => row.id));
}

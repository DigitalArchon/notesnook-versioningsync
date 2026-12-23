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
import { ContentItem, SessionContentItem } from "../types.js";
import { makeSessionContentId } from "../utils/id.js";
import {
  ReceivedVersion,
  Revisions,
  allSetAside,
  deleteReceived,
  isPartOf,
  isReceivedSession,
  isSetAside,
  moveReceived,
  readReceived
} from "./received-versions.js";
import { isSaveOfAVersion, partsOfVersions } from "./version-saves.js";
import { parse, sameData } from "./version-text.js";

/** An edit is dated before the version of it is written, by what saving takes. */
const SAVING = 10 * 1000;
/** What it can take at most, with large files in the note. */
const LONGEST_SAVING = 60 * 60 * 1000;
/** For how long a version can be written to: five minutes, and some to spare. */
const LONGEST_VERSION = 24 * 60 * 60 * 1000;

/**
 * With history sync, an edit made on one computer reaches another twice: as the
 * version its editor made, and as the note itself, which "Fuller version
 * history" keeps too. The received one is then left out, but only when it
 * certainly is that edit, as its date tells (see version-saves), or is the same
 * in every way: it could also be from a phone, used at the same time.
 */
export async function isCovered(db: Database, received: ReceivedVersion) {
  const { noteId, date, title, data } = received;
  if (await isSaveOfAVersion(db, noteId, date)) return true;
  const versions = await db
    .sql()
    .selectFrom("notehistory as v")
    .innerJoin("sessioncontent as c", "c.id", "v.sessionContentId")
    .where("v.noteId", "==", noteId)
    .where("v.id", "not like", "%_received-%")
    .where("v.dateCreated", "<=", date + SAVING)
    .where("v.dateModified", ">=", date)
    .select(["c.data", "c.title"])
    .execute();
  return versions.some(
    (version) =>
      (version.title || "") === title && isSame(version.data, data as any)
  );
}

function isSame(
  a: SessionContentItem["data"] | string | null | undefined,
  b: SessionContentItem["data"] | string | null | undefined
) {
  const [one, other] = [parse(a), parse(b)] as ContentItem["data"][];
  return !!one && !!other && sameData(one, other);
}

/** Which versions to look at: some, or all that were written to since a time. */
export type Compared = { versionIds: string[] } | { since: number };

/**
 * Deletes the received versions that a computer's own version covers, here
 * only: each computer does this by itself, so the others need not be told.
 * An edit that one of them had replaced takes its place again.
 *
 * `check` is called before each and before it is final, and ends it by
 * throwing. Returns the IDs of the deleted ones that were shown.
 */
export async function dropCovered(
  db: Database,
  compared: Compared,
  check: () => void
) {
  const pairs = await madeTogether(db, compared);
  check();
  const covered = await partsOfVersions(db, pairs);
  await addIdentical(db, pairs, covered, check);

  const dropped: string[] = [];
  for (const id of covered) {
    const isDropped = await db.transaction(async (tx) => {
      check();
      const received = await readReceived(tx, id);
      if (!received || !(await isCovered(tx, received))) return false;
      // a note that has become local-only has no part in history sync
      if ((await tx.notes.collection.get(received.noteId))?.localOnly)
        return false;
      await deleteReceived(tx, id);
      if (!isSetAside(id)) await takeBack(tx, id);
      check();
      return !isSetAside(id);
    });
    if (isDropped) dropped.push(id);
  }
  return dropped;
}

/**
 * Deletes a received version for the user, and what is set aside for it as far
 * as the version has all of it. Something else the user hasn't seen, so it
 * takes the version's place. Returns the dates of the deleted ones, by which
 * the other computers know them.
 */
export async function removeReceived(tx: Database, id: string) {
  const version = await readReceived(tx, id);
  await deleteReceived(tx, id);
  if (!version || isSetAside(id)) return [];
  const dates = [version.date];
  for (const aside of await allSetAside(tx, id)) {
    const earlier = await readReceived(tx, aside.id);
    if (!earlier || !isPartOf(earlier, version)) continue;
    await deleteReceived(tx, aside.id);
    dates.push(earlier.date);
  }
  await takeBack(tx, id);
  return dates;
}

/** Of what was set aside for a version now gone, the latest that stands alone. */
export async function takeBack(tx: Database, id: string) {
  const revisions = await Revisions.load(tx);
  for (const aside of (await allSetAside(tx, id)).reverse()) {
    const version = await readReceived(tx, aside.id);
    if (!version || (await isCovered(tx, version))) {
      await deleteReceived(tx, aside.id);
      continue;
    }
    await moveReceived(tx, revisions, aside.id, id);
    await revisions.save(tx);
    return;
  }
}

type Pair = {
  received: string;
  date: number;
  version: string;
  versionCreated: number;
};

/** The received versions, each with those a computer was writing at the time. */
async function madeTogether(db: Database, compared: Compared) {
  const rows = await db
    .sql()
    .selectFrom("notehistory")
    .where("noteId", "in", (eb) =>
      eb
        .selectFrom("notehistory")
        .where((eb) =>
          "since" in compared
            ? eb("dateModified", ">=", compared.since)
            : eb("id", "in", compared.versionIds)
        )
        .select("noteId")
    )
    .where("noteId", "not in", (eb) =>
      eb.selectFrom("notes").where("localOnly", "==", true).select("id")
    )
    .orderBy("noteId")
    .orderBy("dateModified")
    // a received one comes before what was written to last at the same moment
    .orderBy((eb) => eb("id", "not like", "%_received-%"))
    .select(["id", "noteId", "dateCreated", "dateModified"])
    .execute();
  const ids = new Set("since" in compared ? [] : compared.versionIds);
  const isCompared = (row: (typeof rows)[number]) =>
    "since" in compared
      ? (row.dateModified as number) >= compared.since
      : ids.has(row.id);

  const pairs: Pair[] = [];
  for (const [i, row] of rows.entries()) {
    if (!isReceivedSession(row.id)) continue;
    const date = row.dateModified as number;
    for (let j = i + 1; j < rows.length; j++) {
      const { id, noteId, dateCreated, dateModified } = rows[j];
      if (noteId !== row.noteId) break;
      if ((dateModified as number) > date + LONGEST_VERSION) break;
      const versionCreated = dateCreated as number;
      if (
        !isReceivedSession(id) &&
        versionCreated <= date + LONGEST_SAVING &&
        (isCompared(row) || isCompared(rows[j]))
      )
        pairs.push({ received: row.id, date, version: id, versionCreated });
    }
  }
  return pairs;
}

/** Adds the received ones that are the same as one a computer made then. */
async function addIdentical(
  db: Database,
  pairs: Pair[],
  covered: Set<string>,
  check: () => void
) {
  for (const { received, date, version, versionCreated } of pairs) {
    if (covered.has(received) || versionCreated > date + SAVING) continue;
    check();
    const [one, other] = await Promise.all(
      [received, version].map((id) =>
        db
          .sql()
          .selectFrom("sessioncontent")
          .where("id", "==", makeSessionContentId(id))
          .select(["title", "data"])
          .executeTakeFirst()
      )
    );
    if (
      one &&
      other &&
      (one.title || "") === (other.title || "") &&
      isSame(one.data, other.data)
    )
      covered.add(received);
  }
}

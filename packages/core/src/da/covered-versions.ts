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
import {
  ReceivedVersion,
  Revisions,
  allSetAside,
  deleteReceived,
  isSetAside,
  moveReceived,
  readReceived
} from "./received-versions.js";
import { isSaveOfAVersion, receivedSaves } from "./version-saves.js";
import { parse, sameData } from "./version-text.js";

/** An edit is dated before the version of it is written, by what saving takes. */
const SAVING = 10 * 1000;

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

/**
 * Deletes the received versions that a computer's own version covers, here
 * only: each computer does this by itself, so the others need not be told.
 * An edit that one of them had replaced takes its place again.
 *
 * `compared` has the pairs that stay, so that none is compared again. `check`
 * is called before each and before it is final, and ends it by throwing.
 * Returns the IDs of the deleted ones that were shown.
 */
export async function dropCovered(
  db: Database,
  compared: Set<string>,
  check: () => void,
  noteIds?: string[]
) {
  const covered = new Set(await receivedSaves(db, noteIds));
  for (const id of await identical(db, compared, check, noteIds))
    covered.add(id);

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

/** Of what was set aside for a version now gone, the latest that stands alone. */
async function takeBack(tx: Database, id: string) {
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

/** The received versions that are the same as one a computer made then. */
async function identical(
  db: Database,
  compared: Set<string>,
  check: () => void,
  noteIds?: string[]
) {
  const pairs = await db
    .sql()
    .selectFrom("notehistory as r")
    .innerJoin("notehistory as v", "v.noteId", "r.noteId")
    .innerJoin("sessioncontent as rc", "rc.id", "r.sessionContentId")
    .innerJoin("sessioncontent as vc", "vc.id", "v.sessionContentId")
    .where("r.id", "like", "%_received-%")
    .where("v.id", "not like", "%_received-%")
    .whereRef("r.dateModified", "<=", "v.dateModified")
    .where((eb) =>
      eb(eb("r.dateModified", "+", SAVING), ">=", eb.ref("v.dateCreated"))
    )
    .whereRef("rc.title", "is", "vc.title")
    .where("r.noteId", "not in", (eb) =>
      eb.selectFrom("notes").where("localOnly", "==", true).select("id")
    )
    .$if(!!noteIds, (qb) => qb.where("r.noteId", "in", noteIds as string[]))
    .select([
      "r.id as received",
      "r.dateModified as receivedDate",
      "v.id as version",
      "v.dateModified as versionDate",
      "rc.id as receivedContent",
      "vc.id as versionContent"
    ])
    .execute();
  const same = new Set<string>();
  for (const pair of pairs) {
    const key = Object.values(pair).slice(0, 4).join(" ");
    if (compared.has(key)) continue;
    check();
    const data = await db
      .sql()
      .selectFrom("sessioncontent")
      .where("id", "in", [pair.receivedContent, pair.versionContent])
      .select("data")
      .execute();
    if (data.length === 2 && isSame(data[0].data, data[1].data))
      same.add(pair.received);
    else compared.add(key);
  }
  return same;
}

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
import { isCipher } from "../utils/crypto.js";
import { makeSessionContentId } from "../utils/id.js";

/** An edit is dated before the version of it is written, by what saving takes. */
const SAVING = 10 * 1000;
/** Encrypted text can't be compared, but the time of an edit can. */
const SAME_MOMENT = 5 * 1000;
/** How far on to look for a word that was still being typed. */
const NEARBY = 100;

type Data = ContentItem["data"];
type Version = {
  data?: SessionContentItem["data"] | string | null;
  dateCreated: number;
  dateModified: number;
};

/**
 * With history sync, an edit made on one computer reaches another twice: as the
 * version its editor made, and as the note itself, which "Fuller version
 * history" keeps too. The received one is then left out, but only when it is
 * from the time in which the other was written and has nothing that one lacks:
 * it could also be from a phone, used at the same time.
 */
function covers(version: Version, received: Version) {
  const date = received.dateModified;
  if (date < version.dateCreated - SAVING || date > version.dateModified)
    return false;
  const [there, here] = [parse(version.data), parse(received.data)];
  if (!there || !here) return false;
  if (isCipher(there) || isCipher(here))
    return (
      isCipher(there) &&
      isCipher(here) &&
      (there.cipher === here.cipher ||
        version.dateModified - date <= SAME_MOMENT)
    );
  return isOnlyAddedTo(here, there);
}

/** Whether a computer's own version has all of this edit made elsewhere. */
export async function isCovered(
  db: Database,
  noteId: string,
  data: Data,
  date: number
) {
  const versions = await db
    .sql()
    .selectFrom("notehistory as v")
    .innerJoin("sessioncontent as c", "c.id", "v.sessionContentId")
    .where("v.noteId", "==", noteId)
    .where("v.id", "not like", "%_received-%")
    .where("v.dateCreated", "<=", date + SAVING)
    .where("v.dateModified", ">=", date)
    .select(["c.data", "v.dateCreated", "v.dateModified"])
    .execute();
  const received = { data, dateCreated: date, dateModified: date };
  return versions.some((version) => covers(version as Version, received));
}

/**
 * Deletes the received versions that a computer's own version covers, here
 * only: each computer does this by itself, so the others need not be told.
 * `compared` has the pairs that stay, so that none is compared again. `next` is
 * called before each, and can end it by throwing. Returns the IDs of the deleted
 * ones.
 */
export async function dropCovered(
  db: Database,
  compared: Set<string>,
  next: () => void,
  noteIds?: string[]
) {
  const pairs = await db
    .sql()
    .selectFrom("notehistory as r")
    .innerJoin("notehistory as v", "v.noteId", "r.noteId")
    .where("r.id", "like", "%_received-%")
    .where("v.id", "not like", "%_received-%")
    .whereRef("r.dateModified", "<=", "v.dateModified")
    .where((eb) =>
      eb(eb("r.dateModified", "+", SAVING), ">=", eb.ref("v.dateCreated"))
    )
    .$if(!!noteIds, (qb) => qb.where("r.noteId", "in", noteIds as string[]))
    .select([
      "r.id as received",
      "r.dateModified as receivedDate",
      "v.id as version",
      "v.dateModified as versionDate"
    ])
    .execute();
  const dropped: string[] = [];
  for (const pair of pairs) {
    const key = Object.values(pair).join(" ");
    if (compared.has(key)) continue;
    next();
    const isDropped = await db.transaction(async (tx) => {
      const ids = [pair.received, pair.version];
      const sessions = await tx.noteHistory.collection.records(ids);
      const contents = await tx.noteHistory.sessionContent.collection.records(
        ids.map(makeSessionContentId)
      );
      const [received, version] = ids.map((id) => ({
        session: sessions[id],
        data: (
          contents[makeSessionContentId(id)] as SessionContentItem | undefined
        )?.data
      }));
      if (!received.session || !version.session) return false;
      if (
        !covers(
          { ...version.session, data: version.data } as Version,
          { ...received.session, data: received.data } as Version
        )
      )
        return false;
      // not through noteHistory.remove(), which tells the other computers
      await tx.noteHistory.collection.delete([pair.received]);
      await tx.noteHistory.sessionContent.collection.delete([
        makeSessionContentId(pair.received)
      ]);
      return true;
    });
    if (isDropped) dropped.push(pair.received);
    else compared.add(key);
  }
  return dropped;
}

/**
 * Whether `after` is `before` with nothing taken away, as a text is some time
 * later when someone goes on typing. One word may have grown: the one that was
 * being typed.
 */
export function isOnlyAddedTo(before: string, after: string) {
  const [a, b] = [parts(before), parts(after)];
  // ends[i]: where in b the first i parts of a have all been found
  const ends = [0];
  for (let i = 0, j = 0; i < a.length; i++) {
    while (j < b.length && b[j] !== a[i]) j++;
    if (j === b.length) break;
    ends.push(++j);
  }
  if (ends.length > a.length) return true;

  // start: from where in b all parts of a after the i-th can be found
  let start = b.length;
  for (let i = a.length - 1; i >= 0; i--) {
    if (
      i < ends.length &&
      b
        .slice(ends[i], Math.min(start, ends[i] + NEARBY))
        .some((part) => part.startsWith(a[i]))
    )
      return true;
    while (start > 0 && b[start - 1] !== a[i]) start--;
    if (start === 0) return false;
    start--;
  }
  return false;
}

/** Its tags, words and signs. Spaces don't count. */
function parts(html: string) {
  return (
    withoutBlockIds(html).match(
      /<[^>]*>|[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}]/gu
    ) || []
  );
}

/** Core gives paragraphs IDs as it stores a note, but not in its versions. */
export function withoutBlockIds(html: string) {
  return html.replace(/ data-block-id="[^"]*"/g, "");
}

/** Encrypted content is stored as JSON. */
export function parse(data: Version["data"]) {
  if (typeof data !== "string" || !data.startsWith("{")) return data;
  try {
    return JSON.parse(data) as Data;
  } catch {
    return data;
  }
}

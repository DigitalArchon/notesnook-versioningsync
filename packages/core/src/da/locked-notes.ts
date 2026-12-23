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
import { isCipher } from "../utils/crypto.js";

/** Removes a note's versions here: all, or only those anyone could read. */
export async function clearVersions(
  tx: Database,
  noteId: string,
  which: "all" | "readable"
) {
  for (const row of await tx.noteHistory.all(noteId).items()) {
    if (which === "readable") {
      const content = await tx.noteHistory.sessionContent.get(
        row.sessionContentId
      );
      if (content && isCipher(content.data)) continue;
    }
    await tx.noteHistory.collection.delete([row.id]);
    await tx.noteHistory.sessionContent.remove(row.sessionContentId);
  }
}

/**
 * A locked note keeps no readable version. Locking one removes them, here or
 * on another device. This is for those that came another way, such as with a
 * backup of a computer that never heard of the lock.
 */
export async function tidyLockedNotes(tx: Database) {
  const notes = await tx
    .sql()
    .selectFrom("content as c")
    .innerJoin("notehistory as v", "v.noteId", "c.noteId")
    .innerJoin("sessioncontent as s", "s.id", "v.sessionContentId")
    .where("c.locked", "==", true)
    .where("c.deleted", "is not", true)
    .where("s.data", "not like", "{%")
    .select("c.noteId")
    .distinct()
    .execute();
  for (const { noteId } of notes)
    if (noteId) await clearVersions(tx, noteId, "readable");
}

/**
 * The files that are in locked notes and in no other. Their keys are kept with
 * the account's, as Notesnook's other apps read them that way, so the vault
 * doesn't lock them: the app has to ask before it shows or saves one.
 */
export async function filesOnlyInLockedNotes(db: Database) {
  const links = await db
    .sql()
    .selectFrom("relations as r")
    .innerJoin("notes as n", "n.id", "r.fromId")
    .leftJoin("content as c", (join) =>
      join.onRef("c.noteId", "==", "n.id").on("c.deleted", "is not", true)
    )
    .where("r.fromType", "==", "note")
    .where("r.toType", "==", "attachment")
    .where("r.deleted", "is not", true)
    .where("n.deleted", "is not", true)
    .select(["r.toId as fileId", "c.locked"])
    .execute();
  const locked = new Set<string>();
  const open = new Set<string>();
  for (const link of links)
    if (link.fileId) (link.locked ? locked : open).add(link.fileId);
  return new Set([...locked].filter((id) => !open.has(id)));
}

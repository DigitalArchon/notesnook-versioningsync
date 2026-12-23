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

/** Published by NoteHistory when versions are deleted, other than by the limit. */
export const HISTORY_DELETED = "da:historyDeleted";

export type HistoryDeleted = {
  noteIds?: string[];
  sessionId?: string;
  /** Of a version in an editor: it can have been typed on elsewhere since. */
  until?: number;
  /** Of a received one: the edits of its five minutes that were deleted. */
  dates?: number[];
};

/**
 * Tells of deleted history, except that of local-only notes, which is no other
 * computer's affair. To be called while the note is still there: once it is
 * deleted too, nothing says any more that it was local-only.
 */
export async function publishHistoryDeleted(
  db: Database,
  deleted: HistoryDeleted
) {
  const ids =
    deleted.noteIds || (deleted.sessionId ? [noteOf(deleted.sessionId)] : []);
  const local = await localOnlyNotes(db, ids);
  const shared = ids.filter((id) => !local.has(id));
  if (!shared.length) return;
  const event: HistoryDeleted = deleted.sessionId
    ? { ...deleted, noteIds: undefined }
    : { noteIds: shared };
  db.eventManager.publish(HISTORY_DELETED, event);
}

export async function localOnlyNotes(db: Database, ids: string[]) {
  const local = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const notes = await db
      .sql()
      .selectFrom("notes")
      .where("id", "in", ids.slice(i, i + 100))
      .where("localOnly", "==", true)
      .select("id")
      .execute();
    for (const note of notes) local.add(note.id);
  }
  return local;
}

/** The note a version belongs to, from the version's ID. */
export const noteOf = (rowId: string) => rowId.split("_")[0];

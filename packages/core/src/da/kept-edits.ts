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
import type { KeptEdit } from "../api/vault.js";
import { isCipher } from "../utils/crypto.js";
import { getId } from "../utils/id.js";

/**
 * Saves an edit that had to wait for the vault to be unlocked, to the note. If
 * that was edited elsewhere since, its text stays, and the edit becomes a
 * version of it instead.
 */
export async function saveKeptEdit(db: Database, edit: KeptEdit) {
  const { id, sessionId, content, date } = edit;
  if (!(await db.notes.note(id))) return;
  const current = await db.content.findByNoteId(id);
  if (current && current.dateEdited > date) {
    const { type } = content;
    const data = current.locked
      ? await db.vault.encryptVersion(content)
      : content.data;
    return await db.transaction(async (tx) => {
      const version = await tx.noteHistory.add(getId(), {
        noteId: id,
        type,
        data,
        locked: isCipher(data)
      });
      const session = await tx.noteHistory.session(version);
      await tx.noteHistory.collection.put([
        { ...session!, dateCreated: date, dateModified: date }
      ]);
    });
  }
  if (current?.locked)
    await db.vault.save({ id, sessionId: sessionId || getId(), content });
  else await db.notes.add({ id, sessionId, content });
}

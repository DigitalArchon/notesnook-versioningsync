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
import { keepInHistory } from "./received-history.js";

/**
 * Saves an edit that had to wait for the vault to be unlocked. If it is the
 * latest it goes to the note, whose present text, be it from another device,
 * is then a version. If the note was edited elsewhere since, it is the other
 * way round.
 */
export async function saveKeptEdit(
  db: Database,
  { id, sessionId, content, date, replaces }: KeptEdit,
  isLatest: boolean
) {
  const note = await db.notes.note(id);
  if (!note) return;
  const current = await db.content.findByNoteId(id);
  if (isLatest) {
    // the same text, only encrypted with an earlier password, is no version
    if (current && !(current.locked && current.data.cipher === replaces))
      await keepInHistory(db, current, note.title);
    const edit = { id, sessionId: sessionId || getId(), content };
    if (current?.locked) await db.vault.saveOrFail(edit);
    else await db.notes.add(edit);
    return;
  }

  const { type } = content;
  const data = current?.locked
    ? await db.vault.encryptVersion(id, content)
    : content.data;
  await db.transaction(async (tx) => {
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

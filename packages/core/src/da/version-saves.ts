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

import { sql } from "@streetwriters/kysely";
import type Database from "../api/index.js";

const KEY = "daSaves:";
/** Notesnook's sync can bring an edit long after history sync has. */
const KEPT = 30 * 24 * 60 * 60 * 1000;
const MOST = 10_000;
/** What saving can take: the edit is dated first, the version of it last. */
const SAVING = 60 * 60 * 1000;

/**
 * When each save of a version was made, to the millisecond. A version is
 * written to for five minutes, while Notesnook's sync sends the note as it is
 * at any of them. A computer that receives such a state tells by its date that
 * it is part of a version, and not an edit of its own: a phone's, say. Nothing
 * else about it would do, least of all for a locked note.
 *
 * They go with their versions to the user's other computers, and are kept
 * beside them, in the key-value table: Notesnook's own tables stay as they are.
 */
export async function recordSave(
  db: Database,
  versionId: string,
  date: number | undefined
) {
  if (!date || !db.options.daSyncHistory?.()) return;
  await sql`
    INSERT INTO kv (key, value, dateModified)
    VALUES (${KEY + versionId}, ${JSON.stringify([date])}, ${Date.now()})
    ON CONFLICT (key) DO UPDATE SET
      value = json_insert(kv.value, '$[#]', CAST(${date} AS INTEGER)),
      dateModified = excluded.dateModified`.execute(db.sql());
}

/** Saves that came with a version from another computer. */
export async function writeSaves(
  db: Database,
  versionId: string,
  saves: number[]
) {
  await sql`
    REPLACE INTO kv (key, value, dateModified)
    VALUES (${KEY + versionId}, ${JSON.stringify(saves)}, ${Date.now()})
  `.execute(db.sql());
}

export async function savesOf(db: Database, versionIds: string[]) {
  const saves: Record<string, number[]> = {};
  if (!versionIds.length) return saves;
  const { rows } = await sql<{ key: string; value: string }>`
    SELECT key, value FROM kv
    WHERE key IN (${sql.join(versionIds.map((id) => KEY + id))})
  `.execute(db.sql());
  for (const { key, value } of rows)
    saves[key.slice(KEY.length)] = JSON.parse(value);
  return saves;
}

export const areSaves = (saves: unknown): saves is number[] =>
  Array.isArray(saves) &&
  saves.length <= MOST &&
  saves.every((date) => Number.isSafeInteger(date));

/** Whether what has this date is a state of one of the note's versions. */
export async function isSaveOfAVersion(
  db: Database,
  noteId: string,
  date: number
) {
  const { rows } = await sql`
    SELECT 1 FROM notehistory AS v
    JOIN kv ON kv.key = ${KEY} || v.id
    WHERE v.noteId = ${noteId}
      AND EXISTS (SELECT 1 FROM json_each(kv.value) WHERE value = ${date})
    LIMIT 1`.execute(db.sql());
  return rows.length > 0;
}

/** The received versions, of all notes or of some, that are such a state. */
export async function receivedSaves(db: Database, noteIds?: string[]) {
  const { rows } = await sql<{ id: string }>`
    SELECT DISTINCT r.id FROM notehistory AS r
    JOIN notehistory AS v ON v.noteId = r.noteId
    JOIN kv ON kv.key = ${KEY} || v.id
    WHERE r.id LIKE '%_received-%'
      AND r.dateModified <= v.dateModified
      AND r.dateModified >= v.dateCreated - ${SAVING}
      AND r.noteId NOT IN (SELECT id FROM notes WHERE localOnly = 1)
      ${noteIds ? sql`AND r.noteId IN (${sql.join(noteIds)})` : sql``}
      AND EXISTS (
        SELECT 1 FROM json_each(kv.value) WHERE value = r.dateModified
      )`.execute(db.sql());
  return rows.map((row) => row.id);
}

/** Lets go of those whose version is gone, or that are too old to matter. */
export async function tidySaves(db: Database) {
  await sql`
    DELETE FROM kv WHERE key LIKE ${KEY + "%"} AND (
      dateModified < ${Date.now() - KEPT}
      OR substr(key, ${KEY.length + 1}) NOT IN (SELECT id FROM notehistory)
    )`.execute(db.sql());
}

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
import { logger } from "../logger.js";
import type { Item, MaybeDeletedItem } from "../types.js";

const KEY = "daSaves:";
const MOST = 10_000;
/** Longer than sync needs from reading a note to telling that it sends it. */
const READING = 5 * 1000;
/** Any later than this has 13 digits, and is in no other number of that kind. */
const A_DATE = 1e12;

/**
 * When a version was saved, to the millisecond: the dates of its states that
 * can be on other devices.
 */
type Saves = {
  /** The last save of its text, and of its title. */
  text?: number;
  title?: number;
  /** Those replaced a moment ago, and when: sync may be sending one just now. */
  replaced?: [date: number, at: number][];
  /** Those that Notesnook's sync has sent. */
  sent: number[];
};

/**
 * A version is written to for five minutes, while Notesnook's sync sends the
 * note as it is at any time of them. A computer that receives such a state
 * tells by its date that it is part of a version, and not an edit of its own: a
 * phone's, say. Nothing else about it would do, least of all for a locked note.
 *
 * The dates go with their versions to the user's other computers. Here they are
 * beside them, in the key-value table: Notesnook's own tables stay as they are.
 * They are kept whether history sync is on or not, as it can be turned on later.
 */
export async function recordSave(
  db: Database,
  versionId: string,
  what: "text" | "title",
  date: number | undefined
) {
  if (!date) return;
  const saves = (await read(db, [versionId]))[versionId] || { sent: [] };
  const now = Date.now();
  const before = saves[what];
  const replaced = (saves.replaced || []).filter(
    ([, at]) => at > now - READING
  );
  if (before && before !== date) replaced.push([before, now]);
  await write(db, versionId, { ...saves, [what]: date, replaced });
}

/** Notes which states of notes and their texts Notesnook's sync is sending. */
export async function recordSent(
  db: Database,
  items: MaybeDeletedItem<Item>[]
) {
  const sent: [string, number][] = [];
  for (const item of items) {
    if (!("dateEdited" in item) || !item.dateEdited) continue;
    if ("localOnly" in item && item.localOnly) continue;
    if (item.type === "note") sent.push([item.id, item.dateEdited]);
    else if (item.type === "tiptap" && item.noteId)
      sent.push([item.noteId, item.dateEdited]);
  }
  if (!sent.length) return;
  try {
    const { rows } = await sql<{ id: string; date: number; value: string }>`
      SELECT v.id, e.value ->> 1 AS date, kv.value
      FROM json_each(${JSON.stringify(sent)}) AS e
      CROSS JOIN notehistory AS v
        ON v.noteId = e.value ->> 0 AND v.dateModified >= e.value ->> 1
      CROSS JOIN kv ON kv.key = ${KEY} || v.id
      WHERE instr(kv.value, e.value ->> 1) > 0`.execute(db.sql());
    const fresh = rows.filter(
      ({ date, value }) => !(JSON.parse(value) as Saves).sent.includes(date)
    );
    if (!fresh.length) return;
    await db.transaction(async (tx) => {
      for (const { id, date } of fresh) await addSaves(tx, id, [date]);
    });
  } catch (e) {
    // this must never stop a sync
    logger.error(e, "Couldn't note which states of versions were sent");
  }
}

/** Adds dates that others have: sent, or come with a version from its computer. */
export async function addSaves(
  db: Database,
  versionId: string,
  dates: number[]
) {
  const saves = (await read(db, [versionId]))[versionId] || { sent: [] };
  const sent = [...new Set([...saves.sent, ...dates])];
  await write(db, versionId, { ...saves, sent });
}

/** All dates by which others may know a state of each version. */
export async function savesOf(db: Database, versionIds: string[]) {
  const all: Record<string, number[]> = {};
  for (const [id, saves] of Object.entries(await read(db, versionIds))) {
    const { sent, replaced = [], text, title } = saves;
    const dates = new Set([...sent, ...replaced.map(([date]) => date)]);
    for (const date of [text, title]) if (date) dates.add(date);
    all[id] = [...dates].sort((a, b) => a - b).slice(-MOST);
  }
  return all;
}

async function read(db: Database, versionIds: string[]) {
  const saves: Record<string, Saves> = {};
  if (!versionIds.length) return saves;
  const { rows } = await sql<{ key: string; value: string }>`
    SELECT key, value FROM kv
    WHERE key IN (${sql.join(versionIds.map((id) => KEY + id))})
  `.execute(db.sql());
  for (const { key, value } of rows)
    saves[key.slice(KEY.length)] = JSON.parse(value);
  return saves;
}

async function write(db: Database, versionId: string, saves: Saves) {
  if (!saves.replaced?.length) delete saves.replaced;
  await sql`
    REPLACE INTO kv (key, value, dateModified)
    VALUES (${KEY + versionId}, ${JSON.stringify(saves)}, ${Date.now()})
  `.execute(db.sql());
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
  if (date < A_DATE) return false;
  const { rows } = await sql`
    SELECT 1 FROM notehistory AS v
    JOIN kv ON kv.key = ${KEY} || v.id
    WHERE v.noteId = ${noteId} AND instr(kv.value, ${String(date)}) > 0
    LIMIT 1`.execute(db.sql());
  return rows.length > 0;
}

/** Of received versions, each with one of a computer: those that are part of it. */
export async function partsOfVersions(
  db: Database,
  pairs: { received: string; date: number; version: string }[]
) {
  const parts = new Set<string>();
  for (let i = 0; i < pairs.length; i += 5000) {
    const some = pairs
      .slice(i, i + 5000)
      .filter(({ date }) => date >= A_DATE)
      .map(({ received, date, version }) => [received, date, KEY + version]);
    const { rows } = await sql<{ id: string }>`
      SELECT DISTINCT p.value ->> 0 AS id
      FROM json_each(${JSON.stringify(some)}) AS p
      CROSS JOIN kv ON kv.key = p.value ->> 2
      WHERE instr(kv.value, p.value ->> 1) > 0`.execute(db.sql());
    for (const { id } of rows) parts.add(id);
  }
  return parts;
}

/** Lets go of those whose version is gone. */
export async function tidySaves(db: Database) {
  await sql`
    DELETE FROM kv WHERE key LIKE ${KEY + "%"}
      AND substr(key, ${KEY.length + 1}) NOT IN (SELECT id FROM notehistory)
  `.execute(db.sql());
}

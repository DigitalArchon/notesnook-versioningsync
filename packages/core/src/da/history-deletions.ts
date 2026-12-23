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
import { logger } from "../logger.js";
import { HISTORY_DELETED, HistoryDeleted } from "./history-events.js";
import { Marker } from "./history-pack.js";
import { globalVersionId } from "./history-ids.js";

type Recorder = {
  device: string;
  stop(): void;
  /** Settles once everything heard of so far is stored. */
  stored: Promise<void>;
};
const recorders = new WeakMap<Database, Recorder>();

/**
 * Notes which history is deleted here, for the other computers to be told in
 * the next run of history sync. It goes on while history sync is paused or
 * between two runs: a note locked meanwhile must lose its readable versions on
 * the others too.
 */
export function recordHistoryDeletions(db: Database, device: string) {
  if (recorders.get(db)?.device === device) return;
  stopRecordingHistoryDeletions(db);
  const subscription = db.eventManager.subscribe(
    HISTORY_DELETED,
    (deleted: HistoryDeleted) => {
      const at = Date.now();
      recorder.stored = recorder.stored
        .then(() => record(db, device, deleted, at))
        .catch((e) => logger.error(e, "Couldn't note a deletion of history"));
    }
  );
  const recorder: Recorder = {
    device,
    stop: () => subscription.unsubscribe(),
    stored: Promise.resolve()
  };
  recorders.set(db, recorder);
}

export function stopRecordingHistoryDeletions(db: Database) {
  recorders.get(db)?.stop();
  recorders.delete(db);
}

/** The deletions not yet in history sync's own state, oldest first. */
export async function recordedHistoryDeletions(db: Database) {
  await recorders.get(db)?.stored;
  return (await db.kv().read("daHistoryDeletions")) || [];
}

async function record(
  db: Database,
  device: string,
  { noteIds, sessionId, until, dates }: HistoryDeleted,
  at: number
) {
  if (!(await db.user.getUser())) return;
  const markers: Marker[] = sessionId
    ? [{ version: globalVersionId(sessionId, device), until, dates, at }]
    : (noteIds || []).map((noteId) => ({ noteId, at }));
  await db.transaction(async (tx) => {
    const recorded = (await tx.kv().read("daHistoryDeletions")) || [];
    // only ever added to at the end, so that a run can tell which it has taken
    await tx.kv().write("daHistoryDeletions", [...recorded, ...markers]);
  });
}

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

const TO_ANSWER = 10_000;

/**
 * For a file that is back from a backup, and wasn't on this computer: it is
 * uploaded again unless Notesnook's server says it has it. (An upload looks at
 * that once more, so one too many does nothing.)
 *
 * Upstream asks the server while restoring, inside the database transaction.
 * The request needs the database for its access token, and waits for that
 * transaction to end: signed in, a restore could hang for good.
 *
 * Returns whether there was an answer.
 */
export async function uploadAgainIfLost(db: Database, hash: string) {
  const attachment = await db.attachments.attachment(hash);
  if (!attachment?.dateUploaded) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const size = await Promise.race([
    db.fs().getUploadedFileSize(hash),
    new Promise<number>((resolve) => {
      timer = setTimeout(() => resolve(-1), TO_ANSWER);
    })
  ]).catch(() => -1);
  clearTimeout(timer);
  if (size <= 0) await db.attachments.reset(attachment.id);
  return size >= 0;
}

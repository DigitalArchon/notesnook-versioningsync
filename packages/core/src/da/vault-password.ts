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

import type { Cipher } from "@notesnook/crypto";
import type Database from "../api/index.js";
import { logger } from "../logger.js";
import { ContentType } from "../types.js";
import { isCipher } from "../utils/crypto.js";
import { ReceivedHistory, Reencrypted } from "./received-history.js";

type Ready = {
  /** The content this was made from: made again if it has changed since. */
  from: string;
  type: ContentType;
  /** Missing if it opens with the new password already. */
  data?: Cipher<"base64">;
  versions: Reencrypted[];
};

const MOST_TRIES = 20;

/**
 * Changes the vault's password for all of its notes at once, or not at all.
 *
 * Upstream writes note after note, and the vault's key last: cut short, some
 * notes need the new password, the rest the old one, and trying again fails.
 * Here everything is encrypted first, which can take long, and then written in
 * one transaction. A note saved meanwhile is encrypted again before that.
 *
 * `write` runs that transaction while nothing else can save to the vault. It
 * is given the new key, and tells whether the change was made.
 */
export async function changeVaultPassword(
  db: Database,
  vaultId: string,
  check: string,
  oldPassword: string,
  newPassword: string,
  write: (
    key: Cipher<"base64">,
    transaction: () => Promise<boolean>
  ) => Promise<boolean>
) {
  const key = await db.storage().encrypt({ password: newPassword }, check);
  const ready = new Map<string, Ready>();
  for (let i = 0; i < MOST_TRIES; i++) {
    for (const [noteId, content] of (await lockedNotes(db, vaultId)).locked)
      if (ready.get(noteId)?.from !== content.data.cipher)
        ready.set(
          noteId,
          await prepare(db, noteId, content, oldPassword, newPassword)
        );
    const isChanged = await write(key, () =>
      db.transaction(async (tx) => {
        const { locked, unlocked } = await lockedNotes(tx, vaultId);
        for (const [noteId, content] of locked)
          if (ready.get(noteId)?.from !== content.data.cipher) return false;

        for (const [noteId] of locked) {
          const { data, type, versions } = ready.get(noteId) as Ready;
          await ReceivedHistory.replace(tx, versions);
          if (data)
            await tx.content.add({
              noteId,
              sessionId: `${Date.now()}`,
              data,
              dateEdited: Date.now(),
              type
            });
        }
        for (const noteId of unlocked)
          await tx.relations.unlink(
            { id: vaultId, type: "vault" },
            { id: noteId, type: "note" }
          );
        await tx.vaults.add({ id: vaultId, key });
        return true;
      })
    );
    if (isChanged) return;
  }
  throw new Error(
    "The notes in the vault keep changing. Its password is still the old one: try again in a moment."
  );
}

async function lockedNotes(db: Database, vaultId: string) {
  const locked = new Map<
    string,
    { type: ContentType; data: Cipher<"base64"> }
  >();
  const unlocked: string[] = [];
  const relations = await db.relations
    .from({ id: vaultId, type: "vault" }, "note")
    .get();
  for (const { toId: noteId } of relations) {
    const content = await db.content.findByNoteId(noteId);
    if (content?.locked && isCipher(content.data))
      locked.set(noteId, { type: content.type, data: content.data });
    else unlocked.push(noteId);
  }
  return { locked, unlocked };
}

async function prepare(
  db: Database,
  noteId: string,
  { type, data }: { type: ContentType; data: Cipher<"base64"> },
  oldPassword: string,
  newPassword: string
): Promise<Ready> {
  const storage = db.storage();
  const versions = await new ReceivedHistory(db).reencrypt(
    noteId,
    oldPassword,
    newPassword
  );
  let text;
  try {
    text = await storage.decrypt({ password: oldPassword }, data);
  } catch (e) {
    // an earlier change was cut short after this note: it is done already
    const isDone = await storage.decrypt({ password: newPassword }, data).then(
      () => true,
      () => false
    );
    if (isDone) return { from: data.cipher, type, versions };
    logger.error(e, `Could not decrypt content of note ${noteId}`);
    throw new Error(
      `Could not decrypt content of note ${noteId}. Error: ${
        (e as Error).message
      }`
    );
  }
  return {
    from: data.cipher,
    type,
    versions,
    data: await storage.encrypt({ password: newPassword }, text)
  };
}

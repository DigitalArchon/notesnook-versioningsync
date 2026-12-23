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
import { Revisions } from "./received-versions.js";

type Encrypted = Cipher<"base64">;
type LockedNote = { type: ContentType; data: Encrypted; isInVault: boolean };
type LockedVersion = { id: string; contentId: string; state: string };

const MOST_TRIES = 20;
class Changed extends Error {}

/**
 * Changes the vault's password for all of its notes at once, or not at all.
 *
 * Upstream writes note after note, and the vault's key last: cut short, some
 * notes need the new password, the rest the old one, and trying again fails.
 * Here everything is encrypted first, which can take long, and then written in
 * one transaction. What is saved or arrives meanwhile, a note or a version, is
 * encrypted again before that.
 *
 * With "Fuller version history" the stored versions of locked notes go along:
 * the history view would no longer open them, and restoring one would put
 * old-password text into the note.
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
    key: Encrypted,
    transaction: () => Promise<boolean>
  ) => Promise<boolean>
) {
  const storage = db.storage();
  const key = await storage.encrypt({ password: newPassword }, check);
  const opens = (password: string, data: Encrypted) =>
    storage.decrypt({ password }, data).catch(() => undefined);

  /** What was encrypted again, by what it was made from. */
  const notes = new Map<string, Encrypted | "is done" | "opens with neither">();
  const versions = new Map<string, Encrypted | "left alone">();
  const prepareNote = async (
    noteId: string,
    { data, isInVault }: LockedNote
  ) => {
    if (notes.has(data.cipher)) return;
    const text = await opens(oldPassword, data);
    if (text !== undefined)
      notes.set(
        data.cipher,
        await storage.encrypt({ password: newPassword }, text)
      );
    // an earlier change was cut short after this note: it is done already
    else if ((await opens(newPassword, data)) !== undefined)
      notes.set(data.cipher, "is done");
    else if (isInVault)
      throw new Error(
        `Could not decrypt content of note ${noteId}. Error: it opens with neither password.`
      );
    else {
      logger.warn("A locked note outside the vault stays as it is", { noteId });
      notes.set(data.cipher, "opens with neither");
    }
  };
  /** In what state each version was when it was last looked at. */
  const seen = new Map<string, { state: string; cipher?: string }>();
  const prepareVersion = async ({ id, contentId, state }: LockedVersion) => {
    if (seen.get(id)?.state === state) return;
    const data = (await db.noteHistory.sessionContent.get(contentId))?.data;
    if (!isCipher(data)) return void seen.set(id, { state });
    seen.set(id, { state, cipher: data.cipher });
    if (versions.has(data.cipher)) return;
    // one that fails has the new password already, or is of an older vault
    const text = await opens(oldPassword, data);
    versions.set(
      data.cipher,
      text === undefined
        ? "left alone"
        : await storage.encrypt({ password: newPassword }, text)
    );
  };

  for (let i = 0; i < MOST_TRIES; i++) {
    for (const [noteId, note] of (await lockedNotes(db, vaultId)).locked)
      await prepareNote(noteId, note);
    for (const version of await lockedVersions(db))
      await prepareVersion(version);

    const isChanged = await write(key, () =>
      db
        .transaction(async (tx) => {
          const { locked, unlocked } = await lockedNotes(tx, vaultId);
          for (const { data } of locked.values())
            if (!notes.has(data.cipher)) throw new Changed();
          const stored = await lockedVersions(tx);
          for (const { id, state } of stored)
            if (seen.get(id)?.state !== state) throw new Changed();

          const revisions = await Revisions.load(tx);
          for (const { id, contentId } of stored) {
            const cipher = seen.get(id)?.cipher;
            const data = cipher && versions.get(cipher);
            if (!data || data === "left alone") continue;
            await tx.noteHistory.sessionContent.collection.update(
              [contentId],
              { data },
              { modify: false, sendEvent: false }
            );
            revisions.set(id, { revision: revisions.of(id) + 1, local: true });
          }
          await revisions.save(tx);

          const vault = { id: vaultId, type: "vault" as const };
          for (const [noteId, { type, data, isInVault }] of locked) {
            const encrypted = notes.get(data.cipher);
            if (!encrypted || encrypted === "opens with neither") continue;
            if (encrypted !== "is done")
              await tx.content.add({
                noteId,
                sessionId: `${Date.now()}`,
                data: encrypted,
                dateEdited: Date.now(),
                type
              });
            if (!isInVault)
              await tx.relations.add(vault, { id: noteId, type: "note" });
          }
          for (const noteId of unlocked)
            await tx.relations.unlink(vault, { id: noteId, type: "note" });
          await tx.vaults.add({ id: vaultId, key });
          return true;
        })
        .catch((e) => {
          if (e instanceof Changed) return false;
          throw e;
        })
    );
    if (isChanged) return;
  }
  throw new Error(
    "The notes in the vault keep changing. Its password is still the old one: try again in a moment."
  );
}

/**
 * The vault's notes, and locked ones that are in no vault: restoring a version
 * from before a note was unlocked for good used to leave one so.
 */
async function lockedNotes(db: Database, vaultId: string) {
  const locked = new Map<string, LockedNote>();
  const unlocked: string[] = [];
  const relations = await db.relations
    .from({ id: vaultId, type: "vault" }, "note")
    .get();
  const strays = await db
    .sql()
    .selectFrom("content")
    .where("locked", "==", true)
    .where("noteId", "is not", null)
    .where("noteId", "not in", (eb) =>
      eb
        .selectFrom("relations")
        .where("fromType", "==", "vault")
        .where("toType", "==", "note")
        .where("toId", "is not", null)
        .select("toId")
    )
    .select("noteId")
    .execute();
  for (const [noteIds, isInVault] of [
    [relations.map((relation) => relation.toId), true],
    [strays.map((row) => row.noteId as string), false]
  ] as const)
    for (const noteId of noteIds) {
      const content = await db.content.findByNoteId(noteId);
      if (content?.locked && isCipher(content.data))
        locked.set(noteId, {
          type: content.type,
          data: content.data,
          isInVault
        });
      else if (isInVault) unlocked.push(noteId);
    }
  return { locked, unlocked };
}

/** All encrypted versions, those of notes no longer locked among them. */
async function lockedVersions(db: Database): Promise<LockedVersion[]> {
  if (!db.options.daFullerHistory?.()) return [];
  const revisions = await Revisions.load(db);
  const rows = await db
    .sql()
    .selectFrom("notehistory as v")
    .innerJoin("sessioncontent as c", "c.id", "v.sessionContentId")
    .where((eb) =>
      eb.or([eb("c.locked", "==", true), eb("c.data", "like", "{%")])
    )
    .select(["v.id", "c.id as contentId", "v.dateModified"])
    .execute();
  return rows.map(({ id, contentId, dateModified }) => ({
    id,
    contentId,
    state: `${dateModified}/${revisions.of(id)}`
  }));
}

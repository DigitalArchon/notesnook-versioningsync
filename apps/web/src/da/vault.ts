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

import { filesOnlyInLockedNotes } from "@notesnook/core";
import { db } from "../common/db";
import { showToast } from "../utils/toast";

export const VAULT_LOCKS =
  "The vault locks what is written in a note. The note's title, tags, " +
  "notebooks and reminders, and the names of its files, can still be read " +
  "without the vault's password.";

const MIN_LENGTH = 16;
const MIN_DIFFERENT = 8;

/** Long enough that trying passwords one after another gets nowhere. */
export const isLongPassword = (password: string) =>
  password.length >= MIN_LENGTH && new Set(password).size >= MIN_DIFFERENT;

/**
 * Notesnook's apps turn a vault password into a key in a way that is quick to
 * try, and that can't be changed here, or the phone couldn't open the notes. So
 * the password itself has to be good. A short one is taken when it is given a
 * second time: `accept` fails for the first.
 */
export function longPasswordCheck() {
  let refused: string | undefined;
  return function accept(password: string) {
    if (isLongPassword(password) || password === refused) return;
    refused = password;
    throw new Error(
      "This password could be guessed by someone who gets a copy of your " +
        `notes. ${MIN_LENGTH} characters or more are safer, such as five ` +
        "random words. To use it anyway, submit it again."
    );
  };
}

/**
 * Which of these files may be shown or saved. The vault doesn't lock files
 * themselves (see filesOnlyInLockedNotes), so for those that are only in locked
 * notes the vault has to be open: its password is asked for if it isn't.
 */
export async function filesToOpen(ids: string[]) {
  if (db.vault.unlocked) return ids;
  const locked = await filesOnlyInLockedNotes(db);
  const others = ids.filter((id) => !locked.has(id));
  const held = ids.length - others.length;
  if (!held) return ids;

  if (await db.vault.exists()) {
    const { default: Vault } = await import("../common/vault");
    if (await Vault.unlockVault()) return ids;
  }
  showToast(
    "error",
    held === 1
      ? "One file is in a locked note, and was left out."
      : `${held} files are in locked notes, and were left out.`
  );
  return others;
}

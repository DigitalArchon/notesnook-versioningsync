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

import { desktop } from "../common/desktop-bridge";

/**
 * The key to the database couldn't be read. The system's keyring has it, and
 * that is mostly just locked: deleting the database, which upstream offers as
 * the only way, would lose notes that unlocking it brings back.
 */
export function keyringHelp(deleteDatabase: () => Promise<void>) {
  return {
    explanation:
      "Your notes on this computer are encrypted, and your system's keyring (such as KDE Wallet or GNOME Keyring) keeps the key. It couldn't be read: the keyring is locked, its question was cancelled, or this is another kind of desktop session than the one you used before. Your notes are still there.",
    action:
      "Unlock the keyring, or log out and log in with your password, which mostly unlocks it. Then start the app again. If your system asks for the keyring's password at the start, enter it. If it isn't locked, another program may be keeping it busy, such as a password manager or a remote desktop: close that first.",
    label: "Start again",
    fix: async () => {
      await desktop?.integration.restart.query();
    },
    deleteDatabase: async () => {
      if (
        window.confirm(
          "Delete all notes on this computer?\n\nOnly do this if the keyring or its key is gone for good. What Notesnook has synced comes back when you sign in. Everything else is lost: notes made without an account, notes with Sync off, changes not synced yet, and version history that is only here."
        )
      )
        await deleteDatabase();
    }
  };
}

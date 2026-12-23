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
import { ConfirmDialog } from "../dialogs/confirm";
import { useKeyStore } from "../interfaces/key-store";
import { useEditorStore } from "../stores/editor-store";

/** The desktop part waits a little longer than this, and closes then. */
const TIME_TO_SAVE = 5000;

declare global {
  // eslint-disable-next-line no-var
  var daBeforeClosing: undefined | (() => Promise<true | "asking">);
}

let isAsking = false;

/** Told that the app closes: true once what was typed last is saved. */
async function beforeClosing() {
  if (isAsking) return "asking";
  const isSaved = await useEditorStore
    .getState()
    .flushPendingEdits(undefined, TIME_TO_SAVE);
  // a locked app can't ask
  if (isSaved || useKeyStore.getState().isLocked) return true;

  isAsking = true;
  void ConfirmDialog.show({
    title: "Some changes aren't saved yet",
    message:
      "They are lost if you quit now. To keep them, go back and unlock the vault, or restore the note from the trash, so that they can be saved.",
    negativeButtonText: "Go back",
    positiveButtonText: "Quit and lose them"
  })
    .then((isLost) => isLost && desktop?.da.closeNow.mutate())
    .finally(() => (isAsking = false));
  return "asking";
}

export function saveBeforeClosing() {
  if (IS_DESKTOP_APP) globalThis.daBeforeClosing = beforeClosing;
}

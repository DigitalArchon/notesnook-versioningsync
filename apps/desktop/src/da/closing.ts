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

import { app } from "electron";
import { bringToFront } from "../utils/bring-to-front";
import { config } from "../utils/config";

/**
 * The window saves within 5 seconds what was typed last, or says that the user
 * has to decide. One that doesn't answer has nothing left to save it with.
 */
const TIME_TO_SAVE = 7000;

let isSaved = false;
let isSaving = false;
let whenDecided: (() => void) | undefined;

/** Ends the app, or its window, once the window has saved what was typed last. */
export async function closeWhenSaved(close: () => void) {
  const contents = globalThis.window?.webContents;
  if (
    isSaved ||
    !contents ||
    contents.isDestroyed() ||
    contents.isCrashed() ||
    contents.isLoadingMainFrame()
  )
    return close();
  whenDecided = close;
  if (isSaving) return;

  isSaving = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = await Promise.race([
    contents
      .executeJavaScript("globalThis.daBeforeClosing?.() ?? true")
      .catch(() => true),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(true), TIME_TO_SAVE);
    })
  ]);
  clearTimeout(timer);
  isSaving = false;
  if (answer === "asking") bringToFront();
  else closeNow();
}

/** Everything is saved, or the user has chosen to lose the rest. */
export function closeNow() {
  isSaved = true;
  whenDecided?.();
}

/**
 * Quitting ends the database and more, so the window comes first: before
 * whatever else waits for this event, which looks at `defaultPrevented`.
 */
export function saveBeforeQuitting() {
  app.prependListener("before-quit", (event) => {
    if (isSaved || !globalThis.window) return;
    event.preventDefault();
    void closeWhenSaved(() => app.quit());
  });
}

/** For the window's own close button, unless that only hides the window. */
export function saveBeforeClosing(window: Electron.BrowserWindow) {
  window.on("close", (event) => {
    if (isSaved || config.desktopSettings.closeToSystemTray) return;
    event.preventDefault();
    void closeWhenSaved(() => window.close());
  });
}

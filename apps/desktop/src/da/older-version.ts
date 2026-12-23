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

import { app, dialog } from "electron";
import { JSONStorage } from "../utils/json-storage";
import { DISPLAY_NAME } from "./fork";

const NEWEST = "da-newest-chromium";

/**
 * Chromium deletes what a page has stored when a later Chromium has changed
 * its format, and the key to the notes is there: opened once with an older
 * AppImage, they could never be read again, not even by the newer one.
 *
 * So an older one says so and ends, before there is a page.
 */
export async function refuseNewerNotes() {
  const chromium = parseInt(process.versions.chrome);
  const newest = JSONStorage.get(NEWEST, 0);
  if (chromium >= newest) {
    if (chromium > newest) JSONStorage.set(NEWEST, chromium);
    return false;
  }
  await dialog.showMessageBox({
    type: "error",
    title: DISPLAY_NAME,
    message: "A newer version of this app has opened your notes",
    detail:
      "This older version can't open them any more, and trying would make them " +
      "unreadable for the newer one too. Nothing has been changed: use the " +
      `newer version.\n\nThe notes are in ${app.getPath("userData")}.`,
    buttons: ["Quit"]
  });
  app.exit();
  return true;
}

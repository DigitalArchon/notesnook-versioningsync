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

/**
 * True in every build of this fork. Updates come as new AppImages from the
 * fork's releases, never from Notesnook's update feed, so the desktop app's
 * updater never runs (see api/updater.ts and main.ts).
 */
export const IS_DA_FORK = true;

/**
 * The name people see, as in the web app (APP_TITLE in its vite.config.ts) and
 * the menu entry. app.getName() stays "Notesnook DA": the data folder and the
 * keyring entry are found by it.
 */
export const DISPLAY_NAME = "DA Notesnook Unofficial";

/**
 * Upstream downloads spell-check dictionaries over plain http
 * (http://dictionaries.notesnook.com/, which only redirects to https). The fork
 * asks for https from the start, so nothing on the way can swap the file.
 */
export const SPELLCHECK_DICTIONARIES_URL =
  "https://dictionaries.notesnook.com/";

/** Starts the program as what asks the keyring (see keyring.ts), not as the app. */
export const KEYRING_ONLY = "--da-keyring";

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

/** Chromium's names for what sends them. */
const REPORTS = ["NetworkErrorLogging", "Reporting"];

/**
 * A website can ask the browser to tell someone of failed connections to it,
 * and Chromium does. Cloudflare asks for it in front of Notesnook's servers, and
 * was told of each one that failed. Has to be called before the app is ready.
 */
export function sendNoReports() {
  const off = app.commandLine.getSwitchValue("disable-features");
  app.commandLine.appendSwitch(
    "disable-features",
    [off, ...REPORTS].filter(Boolean).join(",")
  );
}

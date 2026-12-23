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

import { isReceivedSession } from "./received-versions.js";

export const FROM = "_from-";

/** The computer a version was made on, if it came from another of the user's. */
export function deviceOfSession(sessionId: string) {
  const i = sessionId.indexOf(FROM);
  return i < 0 ? undefined : sessionId.slice(i + FROM.length).split("-")[0];
}

/**
 * A version's ID on every computer but the one that made it. There, it is
 * upstream's <note>_<time>, which two computers could both have.
 */
export function globalVersionId(rowId: string, device: string) {
  if (isReceivedSession(rowId) || deviceOfSession(rowId)) return rowId;
  const i = rowId.lastIndexOf("_");
  return `${rowId.slice(0, i)}${FROM}${device}-${rowId.slice(i + 1)}`;
}

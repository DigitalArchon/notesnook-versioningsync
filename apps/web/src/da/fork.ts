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
 * True in every build of this fork. The few places in upstream's code that
 * must behave differently in the fork check it, so that each such change is
 * one visible line.
 */
export const IS_DA_FORK = true;

export const FORK_REPO_URL =
  "https://github.com/DigitalArchon/notesnook-versioningsync";

export const FORK_NOTICE =
  "This is an unofficial fork of Notesnook, made by Digital Archon. It is not " +
  "made, endorsed or supported by Streetwriters, the makers of Notesnook. " +
  "Report problems with it to the fork, not to Notesnook. It is a beta: keep " +
  "backups of your notes.";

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

import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "fs";
import { homedir } from "os";
import path from "path";
import { socketPath } from "./socket";

const MARK =
  "# Written by Notesnook DA, which starts it with the AppImage it runs from.";

/**
 * The command AI tools start. The AppImage's name changes with every version,
 * and it may be moved, so clients are given this instead, and it is written
 * again whenever the app starts. It says where the app is reached, as a client
 * may start it without the variable that has the folder's name.
 */
export const launcherPath = () =>
  path.join(homedir(), ".local", "bin", "notesnook-da-mcp");

export function writeLauncher() {
  const at = launcherPath();
  if (!isOurs(at))
    throw new Error(`${at} is there already, and isn't Notesnook DA's.`);
  const app = process.env.APPIMAGE || process.execPath;
  const run = process.env.APPIMAGE
    ? `exec ${quote(app)} --mcp`
    : `ELECTRON_RUN_AS_NODE=1 exec ${quote(app)} ${quote(
        path.join(__dirname, "mcp-relay.js")
      )}`;
  // for a program that works with the app, and finds that it isn't running
  const open = `[ "$1" = --open ] && exec ${quote(app)}`;
  mkdirSync(path.dirname(at), { recursive: true });
  const part = `${at}.part`;
  const where = `export NOTESNOOK_MCP_SOCKET=${quote(socketPath())}`;
  writeFileSync(part, `#!/bin/sh\n${MARK}\n${open}\n${where}\n${run}\n`);
  chmodSync(part, 0o755);
  renameSync(part, at);
}

export function removeLauncher() {
  const at = launcherPath();
  if (isOurs(at)) rmSync(at, { force: true });
}

function isOurs(at: string) {
  try {
    return readFileSync(at, "utf8").includes(MARK);
  } catch {
    return true; // there is none
  }
}

const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

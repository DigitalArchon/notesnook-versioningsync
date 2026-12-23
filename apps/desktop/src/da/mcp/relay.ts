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

import { connect } from "net";
import path from "path";

/**
 * What an AI tool starts: passes MCP between its own input and output and the
 * running app. It holds no notes and decides nothing. Run by the AppImage with
 * --mcp, as plain Node (see packaging/appimage/AppRun).
 */
const key = process.env.NOTESNOOK_MCP_TOKEN?.trim();
const at =
  process.env.NOTESNOOK_MCP_SOCKET ||
  path.join(
    process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`,
    "notesnook-da",
    "mcp.sock"
  );

function stop(message: string): never {
  process.stderr.write(`Notesnook DA: ${message}\n`);
  process.exit(1);
}

if (!key)
  stop(
    "NOTESNOOK_MCP_TOKEN isn't set. Add this tool in Settings, DA Config, which says what to set."
  );

// never one in whatever folder the client happens to be in
if (!path.isAbsolute(at)) stop(`${at} isn't a full path.`);

const app = connect(at);
app.setEncoding("utf8");
app.on("error", () =>
  stop(
    "the app isn't running, or its access for AI tools is off (Settings, DA Config)."
  )
);
app.write(`${key}\n`);

let isOpen = false;
let first = "";
app.on("data", (data: string) => {
  if (isOpen) return void process.stdout.write(data);
  first += data;
  const end = first.indexOf("\n");
  if (end < 0) return;
  if (first.slice(0, end) !== "ok")
    stop(
      "the key isn't one of a tool with access. Add the tool again in Settings, DA Config."
    );
  isOpen = true;
  process.stdout.write(first.slice(end + 1));
  process.stdin.pipe(app);
});
app.on("close", () => process.exit(isOpen ? 0 : 1));

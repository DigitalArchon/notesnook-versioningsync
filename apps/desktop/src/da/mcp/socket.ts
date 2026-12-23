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
import { chmodSync, mkdirSync, rmSync } from "fs";
import { createServer, Server, Socket } from "net";
import path from "path";
import { handleText } from "./protocol";
import { isApp, toolWithKey } from "./store";
import { backendFor } from "./window";

const MAX_LINE = 4 * 1024 * 1024;
/** An app's message can have a note's pictures in it. */
const MAX_LINE_OF_AN_APP = 64 * 1024 * 1024;
const MAX_CONNECTIONS = 32;

/**
 * Where the relay a client starts (relay.ts) reaches the app: a socket only
 * this user can open, in a folder only they can enter.
 */
export function socketPath() {
  const base = process.env.XDG_RUNTIME_DIR || app.getPath("userData");
  return path.join(base, "notesnook-da", "mcp.sock");
}

let server: Server | undefined;
const connections = new Set<Socket>();

export function startSocket() {
  if (server) return;
  const at = socketPath();
  mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
  chmodSync(path.dirname(at), 0o700);
  rmSync(at, { force: true }); // left by an app that was killed
  const started = createServer(accept);
  started.on("error", (e) => console.error("MCP socket:", e));
  started.listen(at, () => chmodSync(at, 0o600));
  server = started;
}

export function stopSocket() {
  if (!server) return;
  server.close();
  server = undefined;
  for (const connection of connections) connection.destroy();
  rmSync(socketPath(), { force: true });
}

/** The first line is the tool's key; after it, a JSON-RPC message a line. */
function accept(connection: Socket) {
  if (connections.size >= MAX_CONNECTIONS) return connection.destroy();
  connections.add(connection);
  connection.setEncoding("utf8");
  connection.on("close", () => connections.delete(connection));
  connection.on("error", () => connection.destroy());

  let parts: string[] = []; // of the line that hasn't ended yet
  let length = 0;
  let most = MAX_LINE;
  let backend: ReturnType<typeof backendFor> | undefined;
  const deadline = setTimeout(() => connection.destroy(), 5000);
  connection.on("data", (data: string) => {
    length += data.length;
    if (length > most) return connection.destroy();
    let rest = data;
    for (let end; (end = rest.indexOf("\n")) >= 0; ) {
      const line = (parts.join("") + rest.slice(0, end)).trim();
      rest = rest.slice(end + 1);
      parts = [];
      length = rest.length;
      if (!backend) {
        clearTimeout(deadline);
        const tool = toolWithKey(line);
        if (!tool) {
          connection.end("refused\n");
          return;
        }
        backend = backendFor(tool.id);
        if (isApp(tool)) most = MAX_LINE_OF_AN_APP;
        connection.write("ok\n");
      } else if (line)
        handleText(line, backend, app.getVersion()).then((answer) => {
          if (answer && connection.writable) connection.write(`${answer}\n`);
        });
    }
    if (rest) parts.push(rest);
  });
}

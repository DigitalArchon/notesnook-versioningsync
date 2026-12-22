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
import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { handleText } from "./protocol";
import { mcpSettings, toolWithKey } from "./store";
import { backendFor } from "./window";

const MAX_BODY = 4 * 1024 * 1024;

/**
 * MCP over HTTP, for clients that can't start a program. On this computer's
 * own addresses only, never on another interface, which is why it is plain
 * http. A page in a browser can't use it: any request with an Origin, as a
 * browser sends, or for another host's name (DNS rebinding) is refused, and
 * every one needs a tool's key.
 */
let servers: Server[] = [];
export let httpError = "";

export function startHttp() {
  stopHttp();
  const { httpPort } = mcpSettings();
  httpError = "";
  for (const host of ["127.0.0.1", "::1"]) {
    const server = createServer((request, response) => {
      answer(request, response).catch((e) => {
        console.error("MCP over HTTP:", e);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    server.requestTimeout = 90_000;
    server.on("error", (e: NodeJS.ErrnoException) => {
      // a computer without IPv6 has no ::1
      if (host === "::1") return;
      httpError =
        e.code === "EADDRINUSE"
          ? `Port ${httpPort} is used by another program.`
          : e.message;
    });
    server.listen(httpPort, host);
    servers.push(server);
  }
}

export function stopHttp() {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  servers = [];
}

async function answer(request: IncomingMessage, response: ServerResponse) {
  const refuse = (status: number, message: string) => {
    response.writeHead(status, {
      "Content-Type": "application/json",
      ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}),
      ...(status === 405 ? { Allow: "POST" } : {})
    });
    response.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message }
      })
    );
  };
  const { httpPort } = mcpSettings();
  const hosts = ["127.0.0.1", "localhost", "[::1]"].map(
    (h) => `${h}:${httpPort}`
  );
  if (request.headers.origin !== undefined)
    return refuse(403, "Requests from web pages aren't taken.");
  if (!hosts.includes((request.headers.host || "").toLowerCase()))
    return refuse(403, "Not this computer's own address.");
  if ((request.url || "").split("?")[0] !== "/mcp")
    return refuse(404, "Not found.");
  // no stream is offered: every answer comes with its request
  if (request.method !== "POST") return refuse(405, "Only POST.");

  const [, key] =
    /^Bearer\s+(\S+)$/i.exec(request.headers.authorization || "") || [];
  const tool = toolWithKey(key);
  if (!tool)
    return refuse(
      401,
      "A tool's key is needed (Notesnook: Settings, DA Config)."
    );

  let body = "";
  request.setEncoding("utf8");
  for await (const chunk of request) {
    body += chunk;
    if (body.length > MAX_BODY) return refuse(413, "Too large.");
  }
  const text = await handleText(body, backendFor(tool.id), app.getVersion());
  if (!text) {
    response.writeHead(202);
    return void response.end();
  }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(text);
}

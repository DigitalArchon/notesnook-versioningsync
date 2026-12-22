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

import { createHmac, timingSafeEqual } from "crypto";

/** As much of tor's control protocol (its control-spec) as sync speaks. */
export class TorError extends Error {}

export type Reply = {
  status: number;
  lines: string[];
};

/** Text in as it comes; whole replies out, in order. */
export class ReplyReader {
  private buffer = "";
  private lines: string[] = [];
  private inData = false;

  feed(text: string): Reply[] {
    this.buffer += text;
    const replies: Reply[] = [];
    for (let end; (end = this.buffer.indexOf("\r\n")) >= 0; ) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const reply = this.line(line);
      if (reply) replies.push(reply);
    }
    if (this.buffer.length > 1_000_000)
      throw new TorError("Tor sent a line with no end.");
    return replies;
  }

  private line(line: string): Reply | undefined {
    if (this.inData) {
      if (line === ".") this.inData = false;
      return;
    }
    const [, status, kind, rest] = /^(\d{3})([ \-+])(.*)$/.exec(line) || [];
    if (!status) throw new TorError("Tor sent something that can't be read.");
    this.lines.push(rest);
    if (kind === "+") this.inData = true;
    if (kind !== " ") return;
    const reply = { status: Number(status), lines: this.lines };
    this.lines = [];
    return reply;
  }
}

export const isEvent = ({ status }: Reply) => status === 650;

/** KEY=value and KEY="quoted value" pairs, anywhere in a line. */
export function fields(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, key, value] of text.matchAll(
    /([A-Za-z_]+)=("(?:[^"\\]|\\.)*"|\S*)/g
  ))
    found[key] = value.startsWith('"')
      ? value.slice(1, -1).replace(/\\(.)/g, "$1")
      : value;
  return found;
}

/** A QuotedString, as the control protocol and torrc read one. */
export const quoted = (text: string) =>
  `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * AUTHENTICATE, once tor has shown it read the same cookie. The cookie itself
 * is never sent, and something else answering on the socket is found out.
 */
export function authenticate(cookie: Buffer, nonce: Buffer, challenge: Reply) {
  const { SERVERHASH, SERVERNONCE } = fields(challenge.lines.join(" "));
  if (challenge.status !== 250 || !SERVERHASH || !SERVERNONCE)
    throw new TorError("Tor refused the login.");
  const message = Buffer.concat([
    cookie,
    nonce,
    Buffer.from(SERVERNONCE, "hex")
  ]);
  const sign = (key: string) =>
    createHmac("sha256", key).update(message).digest();
  const expected = sign(
    "Tor safe cookie authentication server-to-controller hash"
  );
  const given = Buffer.from(SERVERHASH, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new TorError("What answered isn't the app's own tor.");
  return `AUTHENTICATE ${sign(
    "Tor safe cookie authentication controller-to-server hash"
  ).toString("hex")}`;
}

export function bootstrapOf(text: string): number | undefined {
  if (!text.includes("BOOTSTRAP")) return;
  const progress = Number(fields(text).PROGRESS);
  return Number.isInteger(progress) ? progress : undefined;
}

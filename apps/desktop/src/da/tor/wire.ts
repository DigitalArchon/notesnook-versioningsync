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

import { Socket, connect } from "net";

const MAX_MESSAGE = 16 * 1024 * 1024;
const MAX_BYTES = 128 * 1024 * 1024;
const FRAME_LIMIT = 180_000; // Tor can be slow
// mostly it takes seconds; when it doesn't, another way there is quicker than more waiting
const TO_REACH_IT = 60_000;

/** Something the user can read about why another computer couldn't be used. */
export class WireError extends Error {}
/** The connection went, which can be Tor's doing: another may well work. */
export class Broken extends WireError {}
/**
 * There was no connection at all. `isUnknown` when what Tor knows of it may be
 * out of date, and is better forgotten before the next try.
 */
export class Unreachable extends Broken {
  constructor(message: string, readonly isUnknown: boolean) {
    super(message);
  }
}

/**
 * A connection between two of the user's computers. Tor encrypts it end to
 * end, to the onion's key. On it go frames: a byte for the kind (J: a JSON
 * message, B: bytes), four for the length, and what it holds.
 */
export class Wire {
  private chunks: Buffer[] = [];
  private size = 0;
  private needed = 0;
  private isOver = false;
  private wake?: () => void;

  constructor(private readonly socket: Socket) {
    socket.on("error", () => socket.destroy());
    // no more is taken in than was asked for: the rest waits in the network
    socket.on("data", (chunk) => {
      this.chunks.push(chunk);
      this.size += chunk.length;
      if (this.size < this.needed) return;
      socket.pause();
      this.wake?.();
    });
    for (const name of ["end", "close"])
      socket.on(name, () => {
        this.isOver = true;
        this.wake?.();
      });
  }

  close() {
    this.socket.end();
    const timer = setTimeout(() => this.socket.destroy(), 2000);
    this.socket.once("close", () => clearTimeout(timer));
  }

  send(message: object) {
    return this.write("J", Buffer.from(JSON.stringify(message)));
  }

  sendBytes(bytes: Buffer) {
    return this.write("B", bytes);
  }

  async receive(limit = FRAME_LIMIT): Promise<Record<string, any>> {
    const bytes = await this.frame("J", MAX_MESSAGE, limit);
    let message: unknown;
    try {
      message = JSON.parse(bytes.toString("utf8"));
    } catch {
      // said below
    }
    if (typeof message !== "object" || !message || Array.isArray(message))
      throw new WireError("The other computer sent something unreadable.");
    return message as Record<string, any>;
  }

  receiveBytes(limit = FRAME_LIMIT) {
    return this.frame("B", MAX_BYTES, limit);
  }

  private async write(kind: "J" | "B", bytes: Buffer) {
    const head = Buffer.alloc(5);
    head.write(kind);
    head.writeUInt32BE(bytes.length, 1);
    const { socket } = this;
    if (socket.destroyed) throw closed();
    socket.write(head);
    if (socket.write(bytes)) return;
    await this.within(Date.now() + FRAME_LIMIT, (done) => {
      socket.once("drain", done);
      socket.once("close", done);
    });
    if (socket.destroyed) throw closed();
  }

  private async frame(kind: "J" | "B", most: number, limit: number) {
    const until = Date.now() + limit;
    const head = await this.read(5, until);
    const length = head.readUInt32BE(1);
    if (head.toString("latin1", 0, 1) !== kind || length > most)
      throw new WireError("The other computer sent something unexpected.");
    return this.read(length, until);
  }

  /** Exactly so many bytes. */
  async read(length: number, until: number): Promise<Buffer> {
    if (this.size < length && !this.isOver) {
      this.needed = length;
      await this.within(until, (done) => {
        this.wake = done;
        this.socket.resume();
      });
      this.wake = undefined;
      this.needed = 0;
    }
    if (this.size < length) throw closed();
    const all = Buffer.concat(this.chunks, this.size);
    this.chunks = [all.subarray(length)];
    this.size -= length;
    return all.subarray(0, length);
  }

  /** Waits for something, but not for ever: then the connection is given up. */
  private within(until: number, start: (done: () => void) => void) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Broken("The other computer stopped answering."));
        this.socket.destroy();
      }, Math.max(0, until - Date.now()));
      start(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

const closed = () => new Broken("The other computer closed the connection.");

// Why tor couldn't reach an onion: its own SOCKS answers (ExtendedErrors)
const NOT_FOUND = "It isn't on, or Notesnook DA isn't running on it.";
const JUST_NOW = "Tor couldn't reach it just now.";
const NOT_ALLOWED =
  "It doesn't know this computer yet, or it was removed there.";
const WHY: Record<number, string> = {
  0x05: "Notesnook DA didn't answer on it.",
  0xf0: NOT_FOUND,
  0xf1: NOT_FOUND,
  0xf4: NOT_ALLOWED,
  0xf5: NOT_ALLOWED
};

/** A connection to an onion service, through tor's SOCKS socket. */
export async function connectTo(
  socks: string,
  address: string,
  port: number,
  signal?: AbortSignal
) {
  if (signal?.aborted) throw new Error("Cancelled.");
  const socket = connect(socks);
  if (signal) {
    const abort = () => socket.destroy();
    signal.addEventListener("abort", abort, { once: true });
    socket.once("close", () => signal.removeEventListener("abort", abort));
  }
  const wire = new Wire(socket);
  const soon = () => Date.now() + 10_000;
  try {
    socket.write(Buffer.from([5, 1, 0]));
    if ((await wire.read(2, soon())).toString("hex") !== "0500")
      throw new WireError("Tor didn't answer as expected.");
    const host = Buffer.from(`${address}.onion`);
    socket.write(
      Buffer.concat([
        Buffer.from([5, 1, 0, 3, host.length]),
        host,
        Buffer.from([port >> 8, port & 255])
      ])
    );
    const [, status, , kind] = await wire.read(4, Date.now() + TO_REACH_IT);
    if (status)
      throw new Unreachable(
        WHY[status] || JUST_NOW,
        WHY[status] === NOT_FOUND || WHY[status] === NOT_ALLOWED
      );
    const length =
      kind === 1 ? 4 : kind === 4 ? 16 : (await wire.read(1, soon()))[0];
    await wire.read(length + 2, soon()); // the address bound: of no use here
    return wire;
  } catch (e) {
    socket.destroy();
    if (!(e instanceof Broken) || e instanceof Unreachable) throw e;
    throw new Unreachable(JUST_NOW, true); // it was tor that didn't answer
  }
}

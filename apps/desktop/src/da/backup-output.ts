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

import fs, { createWriteStream, WriteStream } from "node:fs";
import { mkdir, lstat, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";

export type BackupRequest =
  | { action: "open"; target: string; run: string }
  | { action: "write"; chunk: string }
  | { action: "finish" | "publish" | "abort" | "tidy" };

const MB = 1024 * 1024;
const LEFT_BEHIND =
  /\.nnbackupz\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.part$/;
const DAY = 24 * 60 * 60 * 1000;

// Only the worker touches the selected directory. Publishing requires a
// separate message after a successful flush and close, so a late flush
// cannot turn a timed-out job into a finished backup.
export class BackupOutput {
  private stream?: WriteStream;
  private target = "";
  private part = "";
  private closed?: Promise<void>;
  private failure?: Error;
  private complete = false;
  private fd = -1;
  private waiting = 0;
  private most = 4 * MB;

  async run(request: BackupRequest) {
    switch (request.action) {
      case "open": {
        this.target = request.target;
        await mkdir(path.dirname(this.target), { recursive: true });
        await this.checkDestination();
        const part = this.target + "." + request.run + ".part";
        const stream = (this.stream = createWriteStream(part, {
          flags: "wx",
          mode: 0o600,
          flush: true
        }));
        this.closed = new Promise<void>((resolve, reject) => {
          stream.on("error", (err) => (this.failure ??= err));
          stream.once("close", () =>
            this.failure ? reject(this.failure) : resolve()
          );
        });
        this.closed.catch(() => undefined);
        [this.fd] = await once(stream, "open");
        this.part = part;
        return;
      }
      case "write": {
        const stream = this.stream;
        if (!stream || this.failure)
          throw this.failure ?? new Error("Backup not open.");
        const chunk = Buffer.from(request.chunk, "base64");
        await new Promise<void>((resolve, reject) =>
          stream.write(chunk, (err) =>
            err ? reject(this.failure || err) : resolve()
          )
        );
        this.waiting += chunk.length;
        if (this.waiting >= this.most) await this.flush();
        return;
      }
      case "finish":
        if (!this.stream) throw new Error("Backup not open.");
        this.stream.end();
        await this.closed;
        this.complete = true;
        return;
      case "publish":
        if (!this.complete) throw new Error("Incomplete backup.");
        await this.checkDestination();
        await rename(this.part, this.target);
        this.part = "";
        return;
      case "abort":
        this.stream?.destroy();
        await this.closed?.catch(() => undefined);
        if (this.part) await rm(this.part, { force: true });
        return;
      case "tidy":
        await this.tidy();
    }
  }

  /**
   * The system takes what is written into memory, and the disk or share gets it
   * later. Left to the end, that can be all of a large backup, and take minutes
   * on a slow drive that is doing nothing wrong. Going there bit by bit, less at
   * a time if it is slow, each step takes about a second at most.
   */
  private async flush() {
    const began = Date.now();
    await new Promise<void>((resolve, reject) =>
      fs.fdatasync(this.fd, (err) => (err ? reject(err) : resolve()))
    );
    const took = Date.now() - began;
    this.waiting = 0;
    if (took > 1000) this.most = Math.max(MB, this.most / 2);
    else if (took < 250) this.most = Math.min(16 * MB, this.most * 2);
  }

  /**
   * Deletes what earlier backups left behind here, if the app or the share went
   * away during one. Another computer may be writing to this folder just now, so
   * only what nothing has been added to for a day.
   */
  private async tidy() {
    const folder = path.dirname(this.target);
    for (const name of await readdir(folder)) {
      if (!LEFT_BEHIND.test(name)) continue;
      const file = path.join(folder, name);
      const stats = await lstat(file);
      if (stats.isFile() && Date.now() - stats.mtimeMs > DAY)
        await rm(file, { force: true });
    }
  }

  private async checkDestination() {
    try {
      await lstat(this.target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    throw new Error("A backup with this name already exists.");
  }
}

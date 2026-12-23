/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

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

import { initTRPC } from "@trpc/server";
import { WriteStream, createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { config } from "../utils/config";
import { resolvePath } from "../utils/resolve-path";
import { app } from "electron";

const t = initTRPC.create();

/**
 * DA fork: `closed` tells whether the whole file got to the disk. That is only
 * known once it is closed: a network share can take everything written and
 * report then that it couldn't be stored.
 */
type BackupFile = { stream: WriteStream; error?: Error; closed: Promise<void> };
const activeStreams = new Map<string, BackupFile>();

function openFile(path: string): BackupFile {
  const stream = createWriteStream(path, { encoding: "utf-8", flush: true });
  const file: BackupFile = {
    stream,
    closed: new Promise((resolve, reject) => {
      stream.on("error", (error) => (file.error ??= error));
      stream.once("close", () => (file.error ? reject(file.error) : resolve()));
    })
  };
  // it can fail before anyone asks
  file.closed.catch(() => undefined);
  return file;
}

function generateId() {
  return Math.random().toString(36).slice(2);
}

function getStreamOrThrow(id: string, operation: "write" | "close") {
  const stream = activeStreams.get(id);
  if (!stream) {
    throw new Error(
      `Backup stream not found during ${operation}. The stream may have already been closed or was never opened. Stream id: ${id}`
    );
  }
  return stream;
}

export const backupsRouter = t.router({
  open: t.procedure
    .input(z.object({ filename: z.string() }))
    .mutation(({ input }) => {
      const { filename } = input;
      if (!filename.trim()) {
        throw new Error("Invalid backup filename: filename cannot be empty.");
      }
      if (filename.includes(path.sep) || filename.includes("\\"))
        throw new Error(
          `Invalid backup filename: expected a plain file name without path separators, received "${filename}".`
        );
      const resolvedBackupDir = resolvePath(config.backupDirectory);
      const backupPath = path.resolve(resolvedBackupDir, filename);
      const relativeBackupPath = path.relative(resolvedBackupDir, backupPath);
      if (
        relativeBackupPath.startsWith("..") ||
        path.isAbsolute(relativeBackupPath)
      )
        throw new Error(
          `Invalid backup filename: resolved path "${backupPath}" is outside the configured backup directory "${resolvedBackupDir}". The configured backup directory may be invalid.`
        );

      mkdirSync(resolvedBackupDir, { recursive: true });
      const id = generateId();
      activeStreams.set(id, openFile(backupPath));
      return id;
    }),

  write: t.procedure
    .input(z.object({ id: z.string(), chunk: z.string() }))
    .mutation(({ input }) => {
      const file = getStreamOrThrow(input.id, "write");
      return new Promise<void>((resolve, reject) => {
        file.stream.write(Buffer.from(input.chunk, "base64"), (err) =>
          err ? reject(file.error || err) : resolve()
        );
      });
    }),

  close: t.procedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      const file = getStreamOrThrow(input.id, "close");
      file.stream.end();
      await file.closed.finally(() => activeStreams.delete(input.id));
    })
});

app.on("before-quit", () => {
  try {
    for (const { stream } of activeStreams.values()) {
      stream.end();
    }
  } catch {
    // ignore
  }
});

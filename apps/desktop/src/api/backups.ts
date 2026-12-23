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
import { randomUUID } from "node:crypto";
import { createFolderWorker } from "../da/folder";
import type { BackupRequest } from "../da/backup-output";
import path from "node:path";
import { z } from "zod";
import { config } from "../utils/config";
import { resolvePath } from "../utils/resolve-path";
import { app } from "electron";

const t = initTRPC.create();

type Backup = {
  target: string;
  busy: boolean;
  worker: ReturnType<typeof createFolderWorker>;
};
const jobs = new Map<string, Backup>();
/** What has to be written in ten seconds: characters of base64, in fours. */
const PIECE = 1024 * 1024;

async function run(id: string, operation: BackupRequest) {
  const job = jobs.get(id);
  if (!job) throw new Error("Backup stream not found.");
  if (job.busy) throw new Error("Backup operation still in progress.");
  job.busy = true;
  const call = (request: BackupRequest) =>
    job.worker.folderCall<void>(
      "backup",
      { ...request, run: id },
      ["abort", "tidy"].includes(request.action) ? 2000 : 10000
    );
  let done = false;
  try {
    await call(operation);
    if (operation.action === "finish") {
      if (!jobs.has(id)) throw new Error("Backup cancelled.");
      await call({ action: "publish" });
      done = true;
      // the backup is made, whatever becomes of this
      await call({ action: "tidy" }).catch(() => undefined);
    }
  } catch (err) {
    done = true;
    if (jobs.has(id) && job.worker.active)
      await call({ action: "abort" }).catch(() => undefined);
    throw err;
  } finally {
    job.busy = false;
    if (done) {
      jobs.delete(id);
      job.worker.stop();
    }
  }
}

export const backupsRouter = t.router({
  open: t.procedure
    .input(z.object({ filename: z.string() }))
    .mutation(async ({ input }) => {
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

      if ([...jobs.values()].some((job) => job.target === backupPath))
        throw new Error("A backup with this name is already in progress.");
      const id = randomUUID();
      jobs.set(id, {
        target: backupPath,
        busy: false,
        worker: createFolderWorker({
          silent: "The backup folder isn't answering.",
          ended: "The backup couldn't be written."
        })
      });
      await run(id, { action: "open", target: backupPath, run: id });
      return id;
    }),

  write: t.procedure
    .input(z.object({ id: z.string(), chunk: z.string() }))
    .mutation(async ({ input: { id, chunk } }) => {
      for (let i = 0; i < chunk.length; i += PIECE)
        await run(id, { action: "write", chunk: chunk.slice(i, i + PIECE) });
    }),
  close: t.procedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(input.id, { action: "finish" })),
  abort: t.procedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input: { id } }) => {
      const job = jobs.get(id);
      if (!job) return;
      jobs.delete(id);
      try {
        if (!job.busy)
          await job.worker.folderCall(
            "backup",
            { run: id, action: "abort" },
            2000
          );
      } finally {
        job.worker.stop();
      }
    })
});

app.on("before-quit", (event) => {
  if (event.defaultPrevented) return;
  for (const job of jobs.values()) job.worker.stop();
  jobs.clear();
});

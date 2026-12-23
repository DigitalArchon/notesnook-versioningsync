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

import { UtilityProcess, utilityProcess } from "electron";
import path from "path";

/** A share that is there answers in a fraction of a second. */
const LIMIT = 10_000;

type Waiting = {
  run: string;
  resolve: (result: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

// Each backup has its own disposable process. Stopping history sync must not
// affect it, nor should a stalled backup hold up a different operation.
export function createFolderWorker({
  silent = "The folder isn't answering. It is tried again later.",
  ended = "The folder couldn't be read."
} = {}) {
  let worker: UtilityProcess | undefined;
  let waiting = new Map<number, Waiting>();
  let nextId = 1;

  function start() {
    if (worker) return worker;
    const started = utilityProcess.fork(
      path.join(__dirname, "folder-worker.js"),
      [],
      { serviceName: "Notesnook DA folder", stdio: "ignore" }
    );
    started.on("message", ({ id, result, error }) => {
      const call = waiting.get(id);
      if (!call) return;
      waiting.delete(id);
      clearTimeout(call.timer);
      if (error) call.reject(new Error(describe(error)));
      else call.resolve(result);
    });
    started.on("exit", () => {
      if (worker === started) letGo(ended);
    });
    worker = started;
    return started;
  }

  /**
   * Gives up on the process: it is killed, but not waited for, as one stuck on a
   * dead share may never end. Whatever it still answers is ignored, and the next
   * call gets a new one.
   */
  function letGo(reason: string) {
    const [old, calls] = [worker, waiting];
    worker = undefined;
    waiting = new Map();
    old?.removeAllListeners();
    old?.kill();
    for (const { reject, timer } of calls.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
  }

  function cancelFolderCalls(run: string) {
    // All history I/O for the active sync runs on this disposable worker.
    for (const call of waiting.values()) {
      if (call.run === run) return letGo("History sync stopped.");
    }
  }

  function folderCall<T>(
    operation: string,
    input: { run: string } & Record<string, unknown>,
    timeout = LIMIT
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => letGo(silent), timeout);
      waiting.set(id, { run: input.run, resolve, reject, timer });
      try {
        start().postMessage({ id, operation, input });
      } catch (error) {
        letGo((error as Error).message);
      }
    });
  }

  return {
    folderCall,
    cancelFolderCalls,
    get active() {
      return !!worker;
    },
    stop: () => letGo("Folder operation stopped.")
  };
}

export const { folderCall, cancelFolderCalls } = createFolderWorker();

/** Whether there is something at a path: not if it is on a share that has gone. */
export async function isThere(at: string) {
  const worker = createFolderWorker();
  try {
    return await worker.folderCall<boolean>("exists", { run: "exists", at });
  } catch {
    return false;
  } finally {
    worker.stop();
  }
}

function describe({ code, message }: { code?: string; message: string }) {
  switch (code) {
    case "ENOENT":
      return "The folder isn't there. If it is on a drive or a share, check that it is connected.";
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return "The folder can't be written to.";
    case "ENOSPC":
    case "EDQUOT":
      return "The folder is full.";
    default:
      return message;
  }
}

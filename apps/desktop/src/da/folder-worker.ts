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

import { constants } from "fs";
import { mkdir, open, readdir, rename, rm, stat } from "fs/promises";
import path from "path";
import { BackupOutput, BackupRequest } from "./backup-output";
import {
  ACCOUNT,
  COMPUTER,
  LAYOUT,
  MAX_PACK,
  PACK,
  PART,
  PART_IS_OLD
} from "./layout";

/**
 * Reads and writes the folder history is synced through, in a process of its
 * own (see folder.ts): the folder may be on a share that has gone, and a
 * process stuck on one can be let go of, which a thread can't.
 */
type Where = { folder: string; account: string };

const backup = new BackupOutput();
const operations = {
  backup: (input: BackupRequest) => backup.run(input),
  async list({ folder, account }: Where) {
    // a missing folder is a share that isn't mounted, or a wrong choice: an
    // error, never an empty folder
    if (!(await stat(folder)).isDirectory()) throw new Error("Not a folder.");
    const root = place(folder, account);
    const packs: { device: string; name: string }[] = [];
    for (const device of await names(root)) {
      if (!COMPUTER.test(device)) continue;
      for (const name of await names(path.join(root, device)))
        if (PACK.test(name)) packs.push({ device, name });
        else if (PART.test(name))
          await removeOld(path.join(root, device, name));
    }
    return packs;
  },

  async read(where: Where & { device: string; name: string }) {
    // others can put things in the folder: a pipe would never end, and what is
    // too large would fill the window's memory
    const { O_RDONLY, O_NONBLOCK } = constants;
    const handle = await open(file(where), O_RDONLY | O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_PACK)
        throw new Error("Not a pack: it is no file, or too large.");
      return (await handle.readFile()).toString("base64");
    } finally {
      await handle.close();
    }
  },

  /** Written beside its place and then moved there: whole, or not at all. */
  async write(where: Where & { device: string; name: string; data: string }) {
    if (!(await stat(where.folder)).isDirectory())
      throw new Error("Not a folder.");
    const target = file(where);
    const part = path.join(path.dirname(target), `.${where.name}.part`);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const handle = await open(part, "w", 0o600);
    try {
      await handle.writeFile(Buffer.from(where.data, "base64"));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(part, target);
  },

  async remove(where: Where & { device: string; name: string }) {
    await rm(file(where), { force: true });
  },

  async exists({ at }: { at: string }) {
    return stat(at).then(
      () => true,
      () => false
    );
  }
};

/** Best effort: it is in no one's way. */
async function removeOld(part: string) {
  try {
    if (Date.now() - (await stat(part)).mtimeMs > PART_IS_OLD) await rm(part);
  } catch {
    // it went by itself, or can't be removed
  }
}

function place(folder: string, account: string) {
  if (!path.isAbsolute(folder) || !ACCOUNT.test(account))
    throw new Error("Not a place for history.");
  return path.join(folder, ...LAYOUT, account);
}

function file(where: Where & { device: string; name: string }) {
  if (!COMPUTER.test(where.device) || !PACK.test(where.name))
    throw new Error("Not a pack's name.");
  return path.join(
    place(where.folder, where.account),
    where.device,
    where.name
  );
}

async function names(folder: string) {
  try {
    return await readdir(folder);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

process.parentPort.on("message", async ({ data }) => {
  const { id, operation, input } = data;
  try {
    const result = await operations[operation as keyof typeof operations](
      input
    );
    process.parentPort.postMessage({ id, result });
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    process.parentPort.postMessage({ id, error: { code, message } });
  }
});

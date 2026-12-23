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

import fs from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const folder = vi.hoisted(() => ({ path: "" }));
vi.mock("electron", () => ({ app: { on: () => {} } }));
vi.mock("../src/utils/config", () => ({
  config: {
    get backupDirectory() {
      return folder.path;
    }
  }
}));
vi.mock("../src/utils/resolve-path", () => ({
  resolvePath: (path: string) => path
}));
import { backupsRouter } from "../src/api/backups";

const backups = backupsRouter.createCaller({});
const chunk = Buffer.from("text").toString("base64");
const failure = () =>
  Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
const uncaught = vi.fn();
beforeEach(async () => {
  folder.path = await mkdtemp(join(tmpdir(), "da-backups-"));
  uncaught.mockClear();
  process.on("uncaughtException", uncaught);
});
afterEach(async () => {
  vi.restoreAllMocks();
  process.off("uncaughtException", uncaught);
  await rm(folder.path, { recursive: true, force: true });
});

test("a backup is whole once it is closed", async () => {
  const id = await backups.open({ filename: "a.nnbackupz" });
  await backups.write({ id, chunk });
  await backups.write({ id, chunk });
  await backups.close({ id });
  expect(await readFile(join(folder.path, "a.nnbackupz"), "utf8")).toBe(
    "texttext"
  );
  await expect(backups.close({ id })).rejects.toThrow("not found");
});

test.each(["close", "fsync"] as const)(
  "a backup has failed if the disk or share says so only at the end (%s)",
  async (call) => {
    const id = await backups.open({ filename: "a.nnbackupz" });
    await backups.write({ id, chunk });
    const original = fs[call] as (fd: number, done: () => void) => void;
    vi.spyOn(fs, call).mockImplementation(((
      fd: number,
      done: (error: Error) => void
    ) => original(fd, () => done(failure()))) as any);
    await expect(backups.close({ id })).rejects.toThrow("EIO");
    expect(uncaught).not.toHaveBeenCalled();
  }
);

test("a backup has failed if something of it couldn't be written", async () => {
  const id = await backups.open({ filename: "a.nnbackupz" });
  await backups.write({ id, chunk });
  vi.spyOn(fs, "write").mockImplementationOnce(((...args: any[]) =>
    args.at(-1)(failure())) as any);
  await expect(backups.write({ id, chunk })).rejects.toThrow("EIO");
  await expect(backups.close({ id })).rejects.toThrow("EIO");
  expect(uncaught).not.toHaveBeenCalled();
});

test("a backup that can't even be opened fails, and nothing else does", async () => {
  await fs.promises.mkdir(join(folder.path, "a.nnbackupz"));
  const id = await backups.open({ filename: "a.nnbackupz" });
  await expect(backups.write({ id, chunk })).rejects.toThrow("EISDIR");
  await expect(backups.close({ id })).rejects.toThrow("EISDIR");
  expect(uncaught).not.toHaveBeenCalled();
});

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

import { EventEmitter } from "node:events";
import { BackupOutput, BackupRequest } from "../src/da/backup-output";

const folder = vi.hoisted(() => ({ path: "" }));
const worker = vi.hoisted(() => ({ stall: false, killed: vi.fn() }));
vi.mock("electron", () => ({
  app: { on: () => {} },
  utilityProcess: {
    fork: () => {
      const file = new BackupOutput();
      const events = new EventEmitter();
      return Object.assign(events, {
        kill: worker.killed,
        async postMessage({ id, input }: { id: number; input: BackupRequest }) {
          if (worker.stall) return;
          try {
            await file.run(input);
            events.emit("message", { id });
          } catch (error) {
            events.emit("message", { id, error });
          }
        }
      });
    }
  }
}));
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
  vi.useRealTimers();
  worker.stall = false;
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
  await expect(backups.close({ id })).rejects.toThrow("not found");
  expect(await fs.promises.readdir(folder.path)).toEqual([]);
  expect(uncaught).not.toHaveBeenCalled();
});

test("a backup that can't even be opened fails, and nothing else does", async () => {
  await fs.promises.mkdir(join(folder.path, "a.nnbackupz"));
  await expect(backups.open({ filename: "a.nnbackupz" })).rejects.toThrow(
    "already exists"
  );
  expect(uncaught).not.toHaveBeenCalled();
});

test("aborting never publishes a partial file or replaces another backup", async () => {
  const filename = "a.nnbackupz";
  const id = await backups.open({ filename });
  await backups.write({ id, chunk });
  await expect(readFile(join(folder.path, filename))).rejects.toMatchObject({
    code: "ENOENT"
  });
  await backups.abort({ id });
  expect(await fs.promises.readdir(folder.path)).toEqual([]);
  const next = await backups.open({ filename });
  await backups.write({ id: next, chunk });
  await fs.promises.writeFile(join(folder.path, filename), "existing");
  await expect(backups.close({ id: next })).rejects.toThrow("already exists");
  expect(await readFile(join(folder.path, filename), "utf8")).toBe("existing");
});

test("a missing share is abandoned after ten seconds", async () => {
  vi.useFakeTimers();
  worker.stall = true;
  worker.killed.mockClear();
  const pending = expect(
    backups.open({ filename: "a.nnbackupz" })
  ).rejects.toThrow("isn't answering");
  await vi.advanceTimersByTimeAsync(10000);
  await pending;
  expect(worker.killed).toHaveBeenCalledOnce();
});

test("a late answer after a stalled flush cannot publish a file", async () => {
  const filename = "late.nnbackupz";
  const id = await backups.open({ filename });
  await backups.write({ id, chunk });
  const original = fs.fsync;
  let late = () => {};
  let started = () => {};
  const waiting = new Promise<void>((resolve) => (started = resolve));
  vi.spyOn(fs, "fsync").mockImplementation((fd, done) => {
    late = () => original(fd, done);
    started();
  });
  const closed = new Promise<void>((resolve) => {
    const close = fs.close;
    vi.spyOn(fs, "close").mockImplementation((fd, done) =>
      close(fd, (err) => {
        done(err);
        resolve();
      })
    );
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const timedOut = expect(backups.close({ id })).rejects.toThrow(
    "isn't answering"
  );
  await waiting;
  await vi.advanceTimersByTimeAsync(10000);
  await timedOut;
  late();
  await closed;
  expect(await fs.promises.readdir(folder.path)).not.toContain(filename);
});

test("a large backup goes to the disk bit by bit, not all at the end", async () => {
  const sizes = { write: 0, waiting: 0, most: 0 };
  const { write, fdatasync, fsync } = fs;
  vi.spyOn(fs, "write").mockImplementation(((
    fd: number,
    data: Buffer,
    ...rest: any[]
  ) => {
    sizes.write = Math.max(sizes.write, data.length);
    sizes.waiting += data.length;
    sizes.most = Math.max(sizes.most, sizes.waiting);
    return (write as any)(fd, data, ...rest);
  }) as any);
  vi.spyOn(fs, "fdatasync").mockImplementation((fd, done) => {
    sizes.waiting = 0;
    fdatasync(fd, done);
  });
  let left = -1;
  vi.spyOn(fs, "fsync").mockImplementation((fd, done) => {
    left = sizes.waiting;
    fsync(fd, done);
  });
  const id = await backups.open({ filename: "a.nnbackupz" });
  const large = Buffer.alloc(20 * 1024 * 1024, "text");
  for (let i = 0; i < 4; i++)
    await backups.write({ id, chunk: large.toString("base64") });
  await backups.close({ id });
  const written = await readFile(join(folder.path, "a.nnbackupz"));
  expect(written.equals(Buffer.concat(Array(4).fill(large)))).toBe(true);
  expect(sizes.write).toBeLessThanOrEqual(1024 * 1024);
  expect(sizes.most).toBeLessThanOrEqual(17 * 1024 * 1024);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left).toBeLessThanOrEqual(17 * 1024 * 1024);
});

test("what an earlier backup left behind is deleted after a day, and nothing else", async () => {
  const part = (n: number) =>
    `old.nnbackupz.0000000${n}-1111-4222-8333-444444444444.part`;
  const others = ["old.nnbackupz", "mine.part", "x.nnbackupz.part"];
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const name of [part(1), part(2), ...others]) {
    await fs.promises.writeFile(join(folder.path, name), "x");
    if (name !== part(2))
      await fs.promises.utimes(join(folder.path, name), old, old);
  }
  const id = await backups.open({ filename: "a.nnbackupz" });
  await backups.write({ id, chunk });
  await backups.close({ id });
  expect((await fs.promises.readdir(folder.path)).sort()).toEqual(
    ["a.nnbackupz", part(2), ...others].sort()
  );
});

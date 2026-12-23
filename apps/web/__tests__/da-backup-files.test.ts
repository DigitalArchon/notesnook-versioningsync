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

import { beforeEach, expect, test, vi } from "vitest";
import { StreamableFS, IFileStorage, File } from "@notesnook/streamable-fs";

const shown = vi.hoisted(() => ({ dialog: vi.fn(), toast: vi.fn() }));
vi.mock("../src/dialogs/confirm", () => ({
  ConfirmDialog: { show: shown.dialog }
}));
vi.mock("../src/utils/toast", () => ({ showToast: shown.toast }));

import { restoreFile, tellIncompleteBackup } from "../src/da/backup-files";

/** Storage in memory, with room for so many bytes. */
class Disk implements IFileStorage {
  files = new Map<string, File>();
  chunks = new Map<string, Uint8Array>();
  room = 1000;
  clear = async () => {};
  list = async () => [...this.files.keys()];
  setMetadata = async (name: string, file: File) =>
    void this.files.set(name, file);
  getMetadata = async (name: string) => this.files.get(name);
  deleteMetadata = async (name: string) => void this.files.delete(name);
  writeChunk = async (name: string, data: Uint8Array) => {
    const used = [...this.chunks.values()].reduce((n, c) => n + c.length, 0);
    if (used + data.length > this.room) throw new Error("The disk is full.");
    this.chunks.set(name, data);
  };
  deleteChunk = async (name: string) => {
    if (!this.chunks.delete(name)) throw new Error("No such chunk.");
  };
  readChunk = async (name: string) => this.chunks.get(name);
  chunkSize = async (name: string) => this.chunks.get(name)?.length || 0;
  listChunks = async (prefix: string) =>
    [...this.chunks.keys()].filter((name) => name.startsWith(prefix));
}

const FILE = { hash: "hash", size: 20, mimeType: "image/png" };
/** two chunks of 10 bytes, each with the 17 that encryption adds */
const data = (fill: number, chunks = 2) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < chunks; ++i)
        controller.enqueue(new Uint8Array(27).fill(fill));
      controller.close();
    }
  });

let disk: Disk;
let fs: StreamableFS;
beforeEach(async () => {
  disk = new Disk();
  fs = new StreamableFS(disk);
  vi.clearAllMocks();
  await restoreFile(fs, FILE, data(1));
});

const content = async () =>
  [...disk.chunks].map(([name, bytes]) => [name, bytes[0]]);
const FIRST = [
  ["hash-chunk-0", 1],
  ["hash-chunk-1", 1]
];

test("a restored file takes the place of the one that is there", async () => {
  expect(await content()).toEqual(FIRST);
  await restoreFile(fs, FILE, data(2));
  expect((await content()).map(([, fill]) => fill)).toEqual([2, 2]);
  expect(await fs.list()).toEqual(["hash"]);
});

test("a full disk leaves the file that is there alone", async () => {
  disk.room = 54 + 30;
  await expect(restoreFile(fs, FILE, data(2))).rejects.toThrow("full");
  expect(await content()).toEqual(FIRST);
  expect(await fs.list()).toEqual(["hash"]);
});

test("a file cut short in the backup doesn't replace a whole one", async () => {
  await expect(restoreFile(fs, FILE, data(2, 1))).rejects.toThrow("whole");
  expect(await content()).toEqual(FIRST);
  expect(await fs.list()).toEqual(["hash"]);
});

test("a backup without some of the files says which", async () => {
  const names = ["a.png", "b.png", "c.png", "d.png", "e.png", "f.png", "g.png"];
  await tellIncompleteBackup(names);
  expect(shown.dialog.mock.calls[0][0].message).toContain(
    "a.png, b.png, c.png, d.png, e.png and 2 other files"
  );
  shown.toast.mockReturnValue({ hide: () => {} });
  await tellIncompleteBackup(["a.png"], true);
  expect(shown.toast).toHaveBeenCalledWith(
    "warn",
    expect.stringContaining("a.png"),
    expect.anything(),
    0
  );
});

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

import type { FileHandle, StreamableFS } from "@notesnook/streamable-fs";
import { ConfirmDialog } from "../dialogs/confirm";
import type { ZipEntry } from "../utils/streams/unzip-stream";
import { showToast } from "../utils/toast";

const NAMED = 5;
/** what encryption adds to each chunk, as in interfaces/fs */
const ABYTES = 17;

/** "a.png", or "a.png, b.png and 3 other files" */
export function nameFiles(names: string[]) {
  const others = names.length - NAMED;
  if (others <= 0) return names.join(", ");
  return `${names.slice(0, NAMED).join(", ")} and ${others} other ${
    others === 1 ? "file" : "files"
  }`;
}

/** A backup that lacks files isn't told as a success: it may be all that's left of them. */
export async function tellIncompleteBackup(
  missing: string[],
  background?: boolean
) {
  const message = `Your notes are in the backup, but these files aren't, as they couldn't be downloaded: ${nameFiles(
    missing
  )}.`;
  if (background) {
    const toast = showToast(
      "warn",
      `The backup isn't complete. ${message}`,
      [{ text: "OK", onClick: () => toast.hide(), type: "paragraph" }],
      0
    );
    return;
  }
  await ConfirmDialog.show({
    title: "The backup isn't complete",
    message: `${message} Make another one when you are online, or see Attachments for what is wrong with them.`,
    positiveButtonText: "OK"
  });
}

/**
 * Reads a file in a backup, from its start each time. The entry's own stream()
 * can be read only once, ends as if all were well when bytes have changed, and
 * never ends when the entry can't be opened.
 */
export function readEntry({ entry }: Pick<ZipEntry, "entry">) {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const read = entry.getData?.(writable, {
    checkSignature: true,
    // the last bytes are there before it is known whether they are right
    preventClose: true,
    // as for any stored entry, that isn't checked
    useWebWorkers: false
  });
  Promise.resolve(read)
    .then(() => writable.close())
    .catch((e) => writable.abort(e))
    .catch(() => {});
  return readable;
}

const isNotWhole = () => new Error("The file in the backup isn't whole.");

/**
 * Puts a file from a backup in place. If there is one already, the backup's is
 * read through first: a damaged one would otherwise take the place of a file
 * that works. And if it is the same, as when someone restores on the computer
 * the backup is from, nothing is touched.
 *
 * It is written once, straight to its place, so the disk needs no room for two.
 */
export async function restoreFile(
  fs: Pick<StreamableFS, "createFile" | "deleteFile" | "readFile">,
  file: { hash: string; size: number; mimeType: string },
  read: () => ReadableStream<Uint8Array>
) {
  const { hash, size, mimeType } = file;
  const existing = await fs.readFile(hash);
  if (existing && (await isSameFile(existing, size, read()))) return;

  const handle = await fs.createFile(hash, size, mimeType, { overwrite: true });
  try {
    await read().pipeTo(handle.writeable);
    const written = await fs.readFile(hash);
    if (
      !written ||
      (await written.size()) !== size + written.chunks.length * ABYTES
    )
      throw isNotWhole();
  } catch (e) {
    // a part of a file would be taken for one that is here
    await fs.deleteFile(hash).catch(() => {});
    throw e;
  }
}

/** Reads all of the backup's file, and throws if it isn't whole. */
async function isSameFile(
  existing: FileHandle,
  size: number,
  data: ReadableStream<Uint8Array>
) {
  let isSame = true;
  let length = 0;
  let chunks = 0;
  await data.pipeTo(
    new WritableStream({
      async write(chunk) {
        length += chunk.length;
        const index = chunks++;
        if (isSame)
          isSame = isEqual(
            await existing.readChunk(index).catch(() => null),
            chunk
          );
      }
    })
  );
  if (length !== size + chunks * ABYTES) throw isNotWhole();
  return isSame && chunks === existing.chunks.length;
}

function isEqual(a: Uint8Array | null, b: Uint8Array) {
  if (a?.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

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

import type { StreamableFS } from "@notesnook/streamable-fs";
import { ConfirmDialog } from "../dialogs/confirm";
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
 * Puts a file from a backup in place. The one that is there is replaced only
 * once the new one is written out and whole: a full disk or a damaged backup
 * would otherwise take a file that worked.
 */
export async function restoreFile(
  fs: Pick<StreamableFS, "createFile" | "deleteFile" | "moveFile" | "readFile">,
  file: { hash: string; size: number; mimeType: string },
  data: ReadableStream<Uint8Array>
) {
  const create = (name: string) =>
    fs.createFile(name, file.size, file.mimeType, { overwrite: true });
  const temp = `${file.hash}-temp`;
  try {
    await data.pipeTo((await create(temp)).writeable);
    const written = await fs.readFile(temp);
    if (
      !written ||
      (await written.size()) !== file.size + written.chunks.length * ABYTES
    )
      throw new Error("The file in the backup isn't whole.");
    await fs.moveFile(written, await create(file.hash));
  } catch (e) {
    await fs.deleteFile(temp).catch(() => {});
    throw e;
  }
}

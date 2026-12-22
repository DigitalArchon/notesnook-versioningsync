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

import { initTRPC } from "@trpc/server";
import { createHash } from "crypto";
import { dialog } from "electron";
import { readFile } from "fs/promises";
import { hostname } from "os";
import { z } from "zod";
import { JSONStorage } from "../utils/json-storage";
import { folderCall } from "./folder";
import { mcpRouter } from "./mcp";

const t = initTRPC.create();
const FOLDER = "daHistoryFolder";

/**
 * The folder is chosen in a dialog and kept here: the window can only name
 * packs in it, never a path.
 */
const folder = () => {
  const chosen = JSONStorage.get(FOLDER, "") as string;
  if (!chosen) throw new Error("No folder is chosen.");
  return chosen;
};
const pack = z.object({
  account: z.string(),
  device: z.string(),
  name: z.string()
});

export const daRouter = t.router({
  mcp: mcpRouter,
  /** This computer's name, and an ID that changes if its disk is copied. */
  computer: t.procedure.query(async () => {
    const id = await readFile("/etc/machine-id", "utf8").catch(() => "");
    return {
      name: hostname(),
      machine: createHash("sha256")
        .update(`notesnook-da/${id.trim()}`)
        .digest("hex")
        .slice(0, 32)
    };
  }),
  historyFolder: t.procedure.query(() => JSONStorage.get(FOLDER, "") as string),
  chooseHistoryFolder: t.procedure.mutation(async () => {
    const { filePaths } = await dialog.showOpenDialog({
      title: "The folder to sync version history through",
      buttonLabel: "Use this folder",
      properties: ["openDirectory", "createDirectory"]
    });
    if (filePaths[0]) JSONStorage.set(FOLDER, filePaths[0]);
    return JSONStorage.get(FOLDER, "") as string;
  }),
  listPacks: t.procedure
    .input(z.object({ account: z.string() }))
    .query(({ input }) =>
      folderCall<{ device: string; name: string }[]>("list", {
        ...input,
        folder: folder()
      })
    ),
  readPack: t.procedure
    .input(pack)
    .query(({ input }) =>
      folderCall<string>("read", { ...input, folder: folder() })
    ),
  writePack: t.procedure
    .input(pack.extend({ data: z.string() }))
    .mutation(({ input }) =>
      folderCall<void>("write", { ...input, folder: folder() })
    ),
  removePack: t.procedure
    .input(pack)
    .mutation(({ input }) =>
      folderCall<void>("remove", { ...input, folder: folder() })
    )
});

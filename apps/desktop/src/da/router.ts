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
import { closeNow } from "./closing";
import { cancelFolderCalls, folderCall } from "./folder";
import { mcpRouter } from "./mcp";
import { peers, torRouter } from "./tor";

const t = initTRPC.create();
const FOLDER = "daHistoryFolder";

/**
 * How packs get to the user's other computers: through a folder the user
 * chose, or through this computer's own copy, which the app keeps the same on
 * all of them (da/tor).
 */
const through = z.enum(["folder", "tor"]);

/**
 * The folder is chosen in a dialog and kept here: the window can only name
 * packs in it, never a path.
 */
const folder = (way: z.infer<typeof through>, expected: string) => {
  if (way === "tor") return peers().folder;
  const chosen = JSONStorage.get(FOLDER, "") as string;
  if (!chosen) throw new Error("No folder is chosen.");
  if (chosen !== expected) throw new Error("The history folder changed.");
  return chosen;
};
const pack = z.object({
  through,
  expectedFolder: z.string(),
  run: z.string(),
  account: z.string(),
  device: z.string(),
  name: z.string()
});

export const daRouter = t.router({
  mcp: mcpRouter,
  tor: torRouter,
  closeNow: t.procedure.mutation(closeNow),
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
  stopHistory: t.procedure
    .input(z.string())
    .mutation(({ input }) => cancelFolderCalls(input)),
  listPacks: t.procedure
    .input(
      pack.pick({
        through: true,
        expectedFolder: true,
        run: true,
        account: true
      })
    )
    .query(({ input }) =>
      folderCall<{ device: string; name: string }[]>("list", {
        ...input,
        folder: folder(input.through, input.expectedFolder)
      })
    ),
  readPack: t.procedure.input(pack).query(({ input }) =>
    folderCall<string>("read", {
      ...input,
      folder: folder(input.through, input.expectedFolder)
    })
  ),
  writePack: t.procedure
    .input(pack.extend({ data: z.string() }))
    .mutation(async ({ input }) => {
      await folderCall<void>("write", {
        ...input,
        folder: folder(input.through, input.expectedFolder)
      });
      if (input.through === "tor") peers().changed();
    }),
  removePack: t.procedure.input(pack).mutation(async ({ input }) => {
    await folderCall<void>("remove", {
      ...input,
      folder: folder(input.through, input.expectedFolder)
    });
    if (input.through === "tor") peers().changed();
  })
});

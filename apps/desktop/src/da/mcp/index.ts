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
import { observable } from "@trpc/server/observable";
import { app } from "electron";
import { z } from "zod";
import { httpError, startHttp, stopHttp } from "./http";
import { launcherPath, removeLauncher, writeLauncher } from "./launcher";
import { startSocket, stopSocket } from "./socket";
import { addTool, changeMCPSettings, mcpSettings } from "./store";
import { answerWindowRequest, windowRequests, WindowRequest } from "./window";

let launcherError = "";

/** Starts or stops what the settings say. Off, nothing listens at all. */
export function applyMCPSettings() {
  const { isOn, isHttpOn } = mcpSettings();
  launcherError = "";
  if (isOn) startSocket();
  else stopSocket();
  if (isOn && isHttpOn) startHttp();
  else stopHttp();
  try {
    if (isOn) writeLauncher();
    else removeLauncher();
  } catch (e) {
    launcherError = (e as Error).message;
  }
}

app.once("will-quit", () => {
  stopSocket();
  stopHttp();
});

const t = initTRPC.create();
export const mcpRouter = t.router({
  settings: t.procedure.query(() => {
    const { tools, ...settings } = mcpSettings();
    return {
      ...settings,
      tools: tools.map(({ keyHash: _, ...tool }) => tool),
      command: launcherPath(),
      error: launcherError || httpError
    };
  }),
  change: t.procedure
    .input(
      z.object({
        isOn: z.boolean().optional(),
        isHttpOn: z.boolean().optional(),
        httpPort: z.number().int().min(1024).max(65535).optional()
      })
    )
    .mutation(async ({ input }) => {
      changeMCPSettings(input);
      applyMCPSettings();
      await new Promise((resolve) => setTimeout(resolve, 150)); // for a port in use
    }),
  addTool: t.procedure
    .input(
      z.object({
        name: z.string().min(1).max(60),
        client: z.string().max(40),
        profile: z.string().max(64)
      })
    )
    .mutation(({ input }) => addTool(input)),
  changeTool: t.procedure
    .input(z.object({ id: z.string(), profile: z.string().max(64) }))
    .mutation(({ input }) =>
      changeMCPSettings({
        tools: mcpSettings().tools.map((tool) =>
          tool.id === input.id ? { ...tool, profile: input.profile } : tool
        )
      })
    ),
  removeTool: t.procedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) =>
      changeMCPSettings({
        tools: mcpSettings().tools.filter((tool) => tool.id !== input.id)
      })
    ),
  requests: t.procedure.subscription(() =>
    observable<WindowRequest>((emit) =>
      windowRequests.on((request) => emit.next(request))
    )
  ),
  answer: t.procedure
    .input(
      z.object({
        id: z.number(),
        result: z.any(),
        error: z.string().optional(),
        isLocked: z.boolean().optional()
      })
    )
    .mutation(({ input }) =>
      answerWindowRequest(input.id, input.result, input.error, input.isLocked)
    )
});

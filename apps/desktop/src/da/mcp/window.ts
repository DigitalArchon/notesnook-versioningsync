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

import { TypedEmitter } from "./emitter";
import { Answer, NotReady } from "./protocol";
import { mcpSettings, MCPTool } from "./store";

/**
 * Requests go to the app's window, where the notes, the rules and the vault
 * are, so a tool is held to exactly what the app itself would do.
 */
export type WindowRequest = {
  id: number;
  tool: MCPTool;
  kind: "tools" | "call";
  name?: string;
  args?: Record<string, unknown>;
};

const LIMIT = 20_000;
/** A change may wait for the user's answer, for which the window gives 60 s. */
const LIMIT_FOR_CHANGES = 80_000;
const CALLS_A_MINUTE = 60;

export const windowRequests = new TypedEmitter<WindowRequest>();
const waiting = new Map<
  number,
  { resolve(result: any): void; reject(e: Error): void }
>();
const calls = new Map<string, number[]>();
let nextId = 1;

export function answerWindowRequest(
  id: number,
  result: any,
  error?: string,
  isLocked?: boolean
) {
  const call = waiting.get(id);
  if (!call) return;
  if (error) call.reject(isLocked ? new NotReady(error) : new Error(error));
  else call.resolve(result);
}

function ask(request: Omit<WindowRequest, "id">, limit: number) {
  if (!windowRequests.hasListeners)
    return Promise.reject(
      new NotReady("Notesnook is still starting, or is locked. Open it first.")
    );
  const id = nextId++;
  return new Promise<any>((resolve, reject) => {
    const timer = setTimeout(
      () => settle(reject)(new Error("Notesnook took too long to answer.")),
      limit
    );
    const settle =
      <T>(then: (value: T) => void) =>
      (value: T) => {
        clearTimeout(timer);
        waiting.delete(id);
        then(value);
      };
    waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
    windowRequests.emit({ ...request, id });
  });
}

/** What a tool's requests go through, whichever way it is connected. */
export function backendFor(toolId: string) {
  // looked up each time: a tool removed while connected loses access at once
  const current = () => {
    const tool = mcpSettings().tools.find((t) => t.id === toolId);
    if (!tool || !mcpSettings().isOn)
      throw new Error("This AI tool no longer has access to Notesnook.");
    return tool;
  };
  return {
    tools: async () =>
      (await ask({ tool: current(), kind: "tools" }, LIMIT)) as object[],
    call: async (name: string, args: Record<string, unknown>) => {
      const tool = current();
      const now = Date.now();
      const recent = (calls.get(toolId) || []).filter(
        (at) => now - at < 60_000
      );
      if (recent.length >= CALLS_A_MINUTE)
        return {
          text: "Too many requests. Wait a minute, then go on.",
          isError: true
        };
      calls.set(toolId, [...recent, now]);
      const isChange = /^(create|append|update|save)/.test(name);
      return (await ask(
        { tool, kind: "call", name, args },
        isChange ? LIMIT_FOR_CHANGES : LIMIT
      )) as Answer;
    }
  };
}

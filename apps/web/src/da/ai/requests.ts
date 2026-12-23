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

import { isFeatureAvailable } from "@notesnook/common";
import {
  AppTools,
  NoteTools,
  NoteToolsHooks,
  ProposedChange
} from "@notesnook/core";
import { db } from "../../common/db";
import { desktop } from "../../common/desktop-bridge";
import { useKeyStore } from "../../interfaces/key-store";
import { useEditorStore } from "../../stores/editor-store";
import { logger } from "../../utils/logger";
import { AITool, logAccess, useAIAccess } from "./access";
import { SettingsDialog } from "../../dialogs/settings";
import { ApprovalDialog } from "./approval-dialog";
import { CLIENTS } from "./clients";
import { asNotesnookKeepsIt } from "./pictures";

/**
 * With no answer by then, a change isn't made. Many AI tools give a call up
 * after a minute, whatever becomes of it, so they are told before that.
 */
const TIME_TO_ANSWER = 50_000;

const LOCKED = "Notesnook is locked. The user has to unlock it first.";
const isLocked = () => useKeyStore.getState().isLocked;

type Request = {
  id: number;
  tool: AITool;
  kind: "tools" | "call";
  name?: string;
  args?: Record<string, unknown>;
};

let isAnswering = false;
/**
 * Answers what AI tools ask of the desktop part, once there are notes to give.
 * Once only: the app is built up again each time it is unlocked.
 */
export function answerAITools() {
  if (isAnswering) return;
  isAnswering = true;
  desktop?.da.mcp.requests.subscribe(undefined, {
    onData: async (request) => {
      try {
        const result = await answer(request as Request);
        await desktop?.da.mcp.answer.mutate({ id: request.id, result });
      } catch (e) {
        logger.error(e as Error, "Couldn't answer an AI tool");
        await desktop?.da.mcp.answer.mutate({
          id: request.id,
          result: null,
          error: (e as Error).message,
          isLocked: isLocked()
        });
      }
    }
  });
}

async function answer({ tool, kind, name, args }: Request) {
  if (isLocked()) throw new Error(LOCKED);
  const currentProfile = () => {
    const { isOn, tools, profiles } = useAIAccess.getState();
    const current = tools.find((candidate) => candidate.id === tool.id);
    if (!isOn || isLocked() || !current || current.profile !== tool.profile)
      return;
    return profiles.find((profile) => profile.id === current.profile);
  };
  const profile = currentProfile();
  if (!profile)
    throw new Error(
      "This tool has no access profile. Choose one in Notesnook's settings, DA Config."
    );
  const until = Date.now() + TIME_TO_ANSWER;
  const log = (action: string, notes: { id: string; title: string }[]) =>
    void logAccess({ tool: tool.name, action, notes });

  const hooks: NoteToolsHooks = {
    currentProfile,
    approve: async (change) => {
      const isAllowed = (await ask(tool, change, until)) && !isLocked();
      if (!isAllowed)
        log(
          change.kind === "create"
            ? "wasn't allowed to create"
            : "wasn't allowed to change",
          [{ id: change.noteId || "", title: change.title }]
        );
      return isAllowed;
    },
    isBusy: (noteId) => {
      const editor = useEditorStore.getState();
      return editor
        .getSessionsForNote(noteId)
        .some((session) => editor.isEditing(session.id));
    },
    used: log
  };
  const tools = CLIENTS[tool.client]?.isApp
    ? new AppTools(db, profile, tool.name, {
        ...hooks,
        canTurnSyncOff: async () =>
          (await isFeatureAvailable("syncControls")).isAllowed,
        prepare: asNotesnookKeepsIt,
        open: async (noteId) => {
          await desktop?.integration.bringToFront.query();
          SettingsDialog.close(); // it would be over the note
          await useEditorStore.getState().openSession(noteId);
        }
      })
    : new NoteTools(db, profile, tool.name, hooks);
  if (kind === "tools") return tools.definitions();
  return tools.call(name || "", args);
}

/** One at a time: a second change waits for the answer to the first. */
let last: Promise<unknown> = Promise.resolve();
function ask(tool: AITool, change: ProposedChange, until: number) {
  const answer = last.then(async () => {
    // no time left to read it
    if (until - Date.now() < 5000 || isLocked()) return false;
    await desktop?.integration.bringToFront.query();
    return ApprovalDialog.show({ tool: tool.name, change, until });
  });
  last = answer.catch(() => false);
  return answer;
}

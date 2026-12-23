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

import { expect, test, vi } from "vitest";

const fake = vi.hoisted(() => ({
  listeners: [] as ((request: unknown) => void)[],
  store: new Map<string, unknown>()
}));
vi.mock("../src/common/db", () => ({
  db: {
    kv: () => ({
      read: async (key: string) => fake.store.get(key),
      write: async (key: string, value: unknown) =>
        void fake.store.set(key, value)
    }),
    eventManager: { subscribe: () => ({ unsubscribe() {} }) }
  }
}));
vi.mock("../src/common/desktop-bridge", () => ({
  desktop: {
    da: {
      mcp: {
        state: { query: async () => ({ isOn: false, tools: [] }) },
        requests: {
          subscribe: (_: unknown, { onData }: any) =>
            fake.listeners.push(onData)
        }
      }
    }
  }
}));
vi.mock("../src/stores/editor-store", () => ({ useEditorStore: {} }));
vi.mock("../src/interfaces/key-store", () => ({ useKeyStore: {} }));
vi.mock("../src/da/features", () => ({ useDAFeatures: {} }));
vi.mock("../src/da/history-sync", () => ({ useHistorySync: {} }));
vi.mock("../src/utils/logger", () => ({ logger: console }));
vi.mock("../src/da/ai/approval-dialog", () => ({ ApprovalDialog: {} }));
vi.mock("../src/dialogs/settings", () => ({ SettingsDialog: {} }));
vi.mock("../src/da/ai/pictures", () => ({ asNotesnookKeepsIt: {} }));

import { logAccess, withTitlesOnly } from "../src/da/ai/access";
import { answerAITools } from "../src/da/ai/requests";

test("the log has which notes were read, and nothing of what is in them", async () => {
  const note = { id: "1", title: "Diary", headline: "Dear diary", tags: [] };
  await logAccess({ tool: "Claude", action: "read", notes: [note] });
  expect(fake.store.get("daAIAccessLog")).toMatchObject([
    { tool: "Claude", action: "read", notes: [{ id: "1", title: "Diary" }] }
  ]);
  expect(JSON.stringify(fake.store.get("daAIAccessLog"))).not.toMatch("Dear");
  // what an earlier build wrote
  expect(JSON.stringify(withTitlesOnly({ notes: [note] }))).not.toMatch("Dear");
});

test("a request is answered once, also after the app was locked and built up again", () => {
  answerAITools();
  answerAITools();
  expect(fake.listeners).toHaveLength(1);
});

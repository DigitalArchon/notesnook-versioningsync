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

import { afterEach, expect, test, vi } from "vitest";
import Config from "../src/utils/config";

const fixtures = vi.hoisted(() => ({
  enabled: true,
  toggle: undefined as (() => void) | undefined,
  run: vi.fn(),
  stop: vi.fn(),
  tor: vi.fn(),
  record: vi.fn(),
  stopRecording: vi.fn(),
  events: new Map<string, (...args: any[]) => void>()
}));
vi.mock("@notesnook/core", () => ({
  EVENTS: {
    databaseUpdated: "update",
    userLoggedOut: "out",
    userLoggedIn: "in"
  },
  HistorySync: class {
    run = fixtures.run;
    stop = fixtures.stop;
    deviceNames = async () => ({});
  },
  recordHistoryDeletions: fixtures.record,
  stopRecordingHistoryDeletions: fixtures.stopRecording
}));
vi.mock("../src/common/db", () => ({
  db: {
    user: { getUser: async () => ({ id: "one" }) },
    eventManager: {
      subscribe: (name: string, fn: () => void) => fixtures.events.set(name, fn)
    }
  }
}));
vi.mock("../src/common/desktop-bridge", () => ({
  desktop: {
    da: {
      historyFolder: { query: async () => "/first" },
      computer: { query: async () => ({ machine: "one", name: "One" }) }
    }
  }
}));
vi.mock("../src/stores/app-store", () => ({
  useStore: {
    getState: () => ({ isSyncEnabled: fixtures.enabled }),
    subscribe: (_: unknown, fn: () => void) => (fixtures.toggle = fn)
  }
}));
vi.mock("../src/da/features", () => ({
  useDAFeatures: {
    getState: () => ({ syncHistory: true }),
    subscribe: vi.fn()
  }
}));
vi.mock("../src/utils/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("../src/da/ai/access", () => ({
  useAIAccess: { subscribe: vi.fn() },
  sharedAccessRecords: {}
}));
vi.mock("../src/da/tor/peers", () => ({ followTor: fixtures.tor }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Config.clear();
});

test("logout preserves the history destination with the feature and computer", () => {
  Config.set("da:history-through", "tor");
  Config.set("da:features", { syncHistory: true });
  Config.logout();
  expect(Config.get("da:history-through")).toBe("tor");
  expect(Config.get("da:features")).toEqual({ syncHistory: true });
});

test("restart replaces the timer, disables both transports and refreshes on deletion", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_DESKTOP_APP", true);
  const { initHistorySync, setThrough, useHistorySync } = await import(
    "../src/da/history-sync"
  );
  fixtures.run.mockResolvedValue({ received: 0, removed: 1 });
  await initHistorySync();
  setThrough("folder");
  setThrough("tor");
  await vi.advanceTimersByTimeAsync(5000);
  expect(fixtures.run).toHaveBeenCalledTimes(1);
  expect(useHistorySync.getState().arrivals).toBe(1);
  fixtures.enabled = false;
  fixtures.toggle?.();
  expect(fixtures.tor).toHaveBeenLastCalledWith(
    undefined,
    expect.any(Function)
  );
  // deletions are still noted, for when it goes on
  expect(fixtures.record).toHaveBeenCalled();
  expect(fixtures.stopRecording).not.toHaveBeenCalled();
  fixtures.events.get("update")?.({ collection: "notehistory" });
  await vi.advanceTimersByTimeAsync(240000);
  expect(fixtures.run).toHaveBeenCalledTimes(1);
  fixtures.enabled = true;
  fixtures.toggle?.();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fixtures.run).toHaveBeenCalledTimes(2);
  fixtures.events.get("out")?.();
  await vi.advanceTimersByTimeAsync(240000);
  expect(fixtures.run).toHaveBeenCalledTimes(2);
});

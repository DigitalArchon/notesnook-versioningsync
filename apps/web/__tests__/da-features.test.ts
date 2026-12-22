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

const stored = new Map<string, string>();
vi.stubGlobal("window", {
  localStorage: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value)
  }
});

/** As after a start of the app. */
async function start() {
  vi.resetModules();
  return import("../src/da/features");
}
beforeEach(() => stored.clear());

test("only what changes the look of lists is on from the start", async () => {
  const { useDAFeatures } = await start();
  const on = Object.entries(useDAFeatures.getState()).filter(([, on]) => on);
  expect(on.map(([key]) => key)).toEqual(["clearLists", "clearSearch"]);
});

test("a switch stays as the user left it, and stores nothing about the others", async () => {
  const { setDAFeature } = await start();
  setDAFeature("clearLists", false);
  setDAFeature("fullerHistory", true);
  expect(JSON.parse(stored.get("da:features")!)).toEqual({
    clearLists: false,
    fullerHistory: true
  });
  const { useDAFeatures } = await start();
  expect(useDAFeatures.getState()).toMatchObject({
    clearLists: false,
    clearSearch: true,
    fullerHistory: true,
    syncHistory: false
  });
});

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

const electron = vi.hoisted(() => ({
  app: { getName: () => "App", getPath: () => "/notes", exit: vi.fn() },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) }
}));
const stored = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock("electron", () => electron);
vi.mock("../src/utils/json-storage", () => ({
  JSONStorage: {
    get: (key: string, fallback: unknown) => stored[key] ?? fallback,
    set: (key: string, value: unknown) => (stored[key] = value)
  }
}));

async function startWith(chromium: string) {
  vi.stubGlobal("process", { versions: { chrome: chromium } });
  const { refuseNewerNotes } = await import("../src/da/older-version");
  const isRefused = await refuseNewerNotes();
  vi.unstubAllGlobals();
  return isRefused;
}

beforeEach(() => {
  for (const key in stored) delete stored[key];
  vi.clearAllMocks();
});

test("the same version or a newer one opens the notes", async () => {
  for (const version of ["138.0.7204.251", "138.0.7300.1", "152.0.1.2"])
    expect(await startWith(version)).toBe(false);
  expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
  expect(electron.app.exit).not.toHaveBeenCalled();
});

test("an older one says so and ends, each time", async () => {
  await startWith("152.0.1.2");
  for (let i = 0; i < 2; i++)
    expect(await startWith("138.0.7204.251")).toBe(true);
  expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(2);
  expect(electron.app.exit).toHaveBeenCalledTimes(2);
  expect(await startWith("152.0.1.2")).toBe(false);
});

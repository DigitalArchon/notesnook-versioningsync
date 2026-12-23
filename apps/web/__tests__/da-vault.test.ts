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

const vault = { unlocked: false, exists: vi.fn(async () => true) };
const unlockVault = vi.fn(async () => false);
const showToast = vi.fn();
let locked = new Set<string>();
vi.mock("@notesnook/core", () => ({
  filesOnlyInLockedNotes: async () => locked
}));
vi.mock("../src/common/db", () => ({ db: { vault } }));
vi.mock("../src/utils/toast", () => ({ showToast }));
vi.mock("../src/common/vault", () => ({ default: { unlockVault } }));

const { filesToOpen, isLongPassword, longPasswordCheck } = await import(
  "../src/da/vault"
);
beforeEach(() => {
  vault.unlocked = false;
  vault.exists.mockResolvedValue(true);
  unlockVault.mockReset().mockResolvedValue(false);
  showToast.mockReset();
  locked = new Set(["secret", "also secret"]);
});

test("a password is long enough from sixteen characters, if they differ", () => {
  for (const password of [
    "correct horse battery staple",
    "k7mq-2xfp-9rtz-w4hn",
    "sixteen-letters!"
  ])
    expect(isLongPassword(password)).toBe(true);
  for (const password of [
    "",
    "Tr0ub4dor&3",
    "1".repeat(40),
    "passwordpassword"
  ])
    expect(isLongPassword(password)).toBe(false);
});

test("a short password is taken when it is given again, another one isn't", () => {
  const accept = longPasswordCheck();
  expect(() => accept("short")).toThrow("could be guessed");
  expect(() => accept("other")).toThrow("could be guessed");
  expect(() => accept("other")).not.toThrow();
  expect(() => accept("five random words for this")).not.toThrow();
  expect(() => longPasswordCheck()("other")).toThrow("could be guessed");
});

test("files of locked notes need the vault's password, others don't", async () => {
  expect(await filesToOpen(["open"])).toEqual(["open"]);
  expect(unlockVault).not.toHaveBeenCalled();

  expect(await filesToOpen(["secret"])).toEqual([]);
  expect(await filesToOpen(["open", "secret", "also secret"])).toEqual([
    "open"
  ]);
  expect(unlockVault).toHaveBeenCalledTimes(2);
  expect(showToast.mock.calls.map(([, text]) => text)).toEqual([
    "One file is in a locked note, and was left out.",
    "2 files are in locked notes, and were left out."
  ]);

  unlockVault.mockResolvedValue(true);
  expect(await filesToOpen(["open", "secret"])).toEqual(["open", "secret"]);
});

test("an open vault isn't asked for again, and one that is gone can't be", async () => {
  vault.unlocked = true;
  expect(await filesToOpen(["secret"])).toEqual(["secret"]);
  vault.unlocked = false;
  vault.exists.mockResolvedValue(false);
  expect(await filesToOpen(["secret"])).toEqual([]);
  expect(unlockVault).not.toHaveBeenCalled();
});

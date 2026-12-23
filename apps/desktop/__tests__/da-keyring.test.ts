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

import { EventEmitter } from "events";
import { PassThrough } from "stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const electron = vi.hoisted(() => ({ app: undefined as any }));
const spawn = vi.hoisted(() => vi.fn());
vi.mock("electron", () => electron);
vi.mock("child_process", () => ({ spawn }));

/** Stands in for the process that asks the keyring. */
class Helper extends EventEmitter {
  stdin = new PassThrough();
  stdio = [this.stdin, null, null, new PassThrough()] as const;
  kill = vi.fn();
  asked: any[] = [];
  constructor(answer?: (request: any) => object) {
    super();
    this.stdin.on("data", (lines) => {
      for (const line of String(lines).trim().split("\n")) {
        const request = JSON.parse(line);
        this.asked.push(request);
        if (answer)
          this.stdio[3].write(
            JSON.stringify({ id: request.id, ...answer(request) }) + "\n"
          );
      }
    });
  }
}
const helpers: Helper[] = [];
const answerWith = (answer?: (request: any) => object) =>
  spawn.mockImplementation(() => {
    helpers.push(new Helper(answer));
    return helpers[helpers.length - 1];
  });

let store: string;
let keyring: typeof import("../src/da/keyring");
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.resetModules();
  spawn.mockReset();
  helpers.length = 0;
  store = "";
  electron.app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    getPath: () => "/notes",
    commandLine: { getSwitchValue: () => store }
  });
  keyring = await import("../src/da/keyring");
});
afterEach(() => vi.useRealTimers());

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("each answer goes to who asked, all from one process", async () => {
  answerWith(({ call, text }) => ({
    result: call === "isAvailable" ? true : `${call} ${text}`
  }));
  keyring.prepareKeyring();
  expect(
    await Promise.all([
      keyring.hasKeyring(),
      keyring.encrypt("a"),
      keyring.decrypt("b")
    ])
  ).toEqual([true, "encrypt a", "decrypt b"]);
  expect(spawn).toHaveBeenCalledTimes(1);
});

test("nothing is asked of the keyring before the page needs it", async () => {
  answerWith();
  keyring.prepareKeyring();
  await settle();
  expect(helpers[0].asked).toEqual([]);
});

test("while the keyring doesn't answer, the process is kept; it ends with the app", async () => {
  answerWith();
  const asked = keyring.hasKeyring();
  asked.catch(() => {});
  await settle();
  vi.advanceTimersByTime(600_000);
  expect(helpers[0].kill).not.toHaveBeenCalled();
  electron.app.emit("quit");
  expect(helpers[0].kill).toHaveBeenCalledWith("SIGKILL");
  await expect(asked).rejects.toThrow("Could not decrypt key.");
});

test("once it isn't needed any more it is ended, and started again for the next question", async () => {
  answerWith(() => ({ result: true }));
  await keyring.hasKeyring();
  vi.advanceTimersByTime(5000);
  expect(helpers[0].kill).toHaveBeenCalled();
  await keyring.hasKeyring();
  expect(helpers.length).toBe(2);
});

test("a process that dies is an error, not a keyring that isn't there", async () => {
  answerWith();
  const asked = keyring.hasKeyring();
  helpers[0].emit("exit", 1);
  await expect(asked).rejects.toThrow();
});

test("the same key is asked for once, but one that failed again", async () => {
  let isLocked = true;
  answerWith(() => (isLocked ? { error: "locked" } : { result: "key" }));
  await expect(keyring.decrypt("a")).rejects.toThrow("locked");
  await settle();
  isLocked = false;
  expect(await keyring.decrypt("a")).toBe("key");
  expect(await keyring.decrypt("a")).toBe("key");
  expect(helpers[0].asked.length).toBe(2);
});

test("it uses the keyring the app was told to use", async () => {
  answerWith(() => ({ result: true }));
  store = "gnome-libsecret";
  await keyring.hasKeyring();
  expect(spawn.mock.calls[0][1]).toContain("--password-store=gnome-libsecret");
});

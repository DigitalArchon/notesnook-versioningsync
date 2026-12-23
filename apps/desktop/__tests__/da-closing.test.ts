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
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const electron = vi.hoisted(() => ({ app: undefined as any }));
const settings = vi.hoisted(() => ({ closeToSystemTray: false }));
vi.mock("electron", () => electron);
vi.mock("../src/utils/bring-to-front", () => ({ bringToFront: vi.fn() }));
vi.mock("../src/utils/config", () => ({
  config: { desktopSettings: settings }
}));

/** What the page answers when it is asked to save. */
let answer: () => Promise<unknown>;
let page: Record<string, any>;
let window: any;
let hasQuit: boolean;
let closing: typeof import("../src/da/closing");

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  hasQuit = false;
  settings.closeToSystemTray = false;
  answer = async () => true;
  page = {
    isDestroyed: () => false,
    isCrashed: () => false,
    mainFrame: { executeJavaScript: vi.fn(() => answer()) }
  };
  // as Electron does: the event first, then the end unless it was prevented
  const emits =
    (emitter: EventEmitter, name: string, end: () => void) => () => {
      const event = {
        defaultPrevented: false,
        preventDefault: () => (event.defaultPrevented = true)
      };
      emitter.emit(name, event);
      if (!event.defaultPrevented) end();
    };
  electron.app = new EventEmitter();
  electron.app.quit = vi.fn(
    emits(electron.app, "before-quit", () => (hasQuit = true))
  );
  window = new EventEmitter();
  window.isGone = false;
  window.isDestroyed = () => window.isGone;
  Object.defineProperty(window, "webContents", {
    get() {
      if (window.isGone) throw new TypeError("Object has been destroyed");
      return page;
    }
  });
  window.close = emits(window, "close", () => (window.isGone = true));
  (globalThis as any).window = window;
  closing = await import("../src/da/closing");
  closing.saveBeforeQuitting();
  closing.saveBeforeClosing(window);
});
afterEach(() => {
  delete (globalThis as any).window;
  vi.useRealTimers();
});
const settle = () => vi.advanceTimersByTimeAsync(0);

test("quitting waits for the page to save, once", async () => {
  let saved = (_: unknown) => {};
  answer = () => new Promise((resolve) => (saved = resolve));
  electron.app.quit();
  electron.app.quit();
  await settle();
  expect(hasQuit).toBe(false);
  saved(true);
  await settle();
  expect(hasQuit).toBe(true);
  expect(page.mainFrame.executeJavaScript).toHaveBeenCalledTimes(1);
});

test("so does the window's close button", async () => {
  window.close();
  expect(window.isGone).toBe(false);
  await settle();
  expect(window.isGone).toBe(true);
  electron.app.quit();
  expect(hasQuit).toBe(true);
});

test("closing to the tray saves nothing and closes nothing", async () => {
  settings.closeToSystemTray = true;
  window.prependListener("close", (event: any) => event.preventDefault());
  window.close();
  await settle();
  expect(page.mainFrame.executeJavaScript).not.toHaveBeenCalled();
  expect(window.isGone).toBe(false);
});

test("a page that asks the user keeps the app until they decide", async () => {
  answer = async () => "asking";
  electron.app.quit();
  await vi.advanceTimersByTimeAsync(60000);
  expect(hasQuit).toBe(false);
  closing.closeNow();
  expect(hasQuit).toBe(true);
});

test("a page that doesn't answer is waited for 7 seconds", async () => {
  answer = () => new Promise(() => {});
  electron.app.quit();
  await vi.advanceTimersByTimeAsync(6900);
  expect(hasQuit).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(hasQuit).toBe(true);
});

test.each([
  ["window is gone", () => (window.isGone = true)],
  ["page is gone", () => (page.isDestroyed = () => true)],
  ["page has crashed", () => (page.isCrashed = () => true)],
  ["page has no frame", () => (page.mainFrame = undefined)]
])("quitting isn't held up when the %s", async (_, happens) => {
  happens();
  electron.app.quit();
  await settle();
  expect(hasQuit).toBe(true);
  expect(electron.app.quit.mock.calls.length).toBeLessThan(3);
});

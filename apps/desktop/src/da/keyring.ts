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

import { ChildProcess, spawn } from "child_process";
import { app } from "electron";
import path from "path";
import { createInterface } from "readline";
import type { Readable } from "stream";
import { KEYRING_ONLY } from "./fork";

export type KeyringRequest = {
  id: number;
  call: "isAvailable" | "encrypt" | "decrypt";
  text: string;
};
export type KeyringAnswer = {
  id: number;
  result?: boolean | string;
  error?: string;
};
type Waiting = {
  resolve: (result: any) => void;
  reject: (error: Error) => void;
};

/** Kept for what is asked next, but not for good. */
const KEPT_FOR = 5000;

const ownFolder = () =>
  path.join(
    process.env.XDG_RUNTIME_DIR || app.getPath("userData"),
    "notesnook-da",
    "keyring"
  );

/**
 * Electron's calls to the keyring stop the whole process until it answers, and
 * KDE's wallet doesn't answer while another program keeps it busy. The app
 * stopped before its window was drawn: a running process, and nothing to see.
 * So a process of its own makes these calls.
 *
 * Not Electron's newer ones, which don't stop anything: in KDE's wallet they
 * look for the key under another name, and make a new one. Nobody's notes could
 * be opened any more.
 */
let helper: ChildProcess | undefined;
let idle: NodeJS.Timeout | undefined;
let nextId = 1;
const waiting = new Map<number, Waiting>();

function start() {
  if (helper) return helper;
  const store = app.commandLine.getSwitchValue("password-store");
  const started = spawn(
    process.execPath,
    [
      ...(app.isPackaged ? [] : [app.getAppPath()]),
      KEYRING_ONLY,
      // it shows nothing and runs nothing from the web
      "--ozone-platform=headless",
      "--no-sandbox",
      "--no-zygote",
      `--user-data-dir=${ownFolder()}`,
      ...(store ? [`--password-store=${store}`] : [])
    ],
    { stdio: ["pipe", "ignore", "inherit", "pipe"] }
  );
  const ended = () => {
    if (helper === started) letGo();
  };
  started.on("error", ended);
  started.on("exit", ended);
  started.stdin?.on("error", ended);
  const answers = createInterface({ input: started.stdio[3] as Readable });
  answers.on("line", (line) => {
    const { id, result, error }: KeyringAnswer = JSON.parse(line);
    const call = waiting.get(id);
    waiting.delete(id);
    if (error) call?.reject(new Error(error));
    else call?.resolve(result);
    if (waiting.size === 0) endSoon();
  });
  helper = started;
  return started;
}

function endSoon() {
  clearTimeout(idle);
  idle = setTimeout(letGo, KEPT_FOR);
}

/** It is killed, as it can't end by itself while the keyring doesn't answer. */
function letGo() {
  clearTimeout(idle);
  const old = helper;
  helper = undefined;
  old?.kill("SIGKILL");
  for (const { reject } of waiting.values())
    reject(new Error("Could not decrypt key. The keyring didn't answer."));
  waiting.clear();
}
app.once("quit", letGo);

function ask<T>(call: KeyringRequest["call"], text = "") {
  return new Promise<T>((resolve, reject) => {
    clearTimeout(idle);
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    start().stdin?.write(`${JSON.stringify({ id, call, text })}\n`);
  });
}

/** Has it running by the time the page asks. The keyring isn't asked yet. */
export function prepareKeyring() {
  start();
  endSoon();
}

export const hasKeyring = () => ask<boolean>("isAvailable");
export const encrypt = (text: string) => ask<string>("encrypt", text);

/** The page asks for the same key again and again. */
let last: { encrypted: string; text: Promise<string> } | undefined;
export function decrypt(encrypted: string) {
  if (last?.encrypted !== encrypted) {
    const asked = { encrypted, text: ask<string>("decrypt", encrypted) };
    asked.text.catch(() => {
      if (last === asked) last = undefined;
    });
    last = asked;
  }
  return last.text;
}

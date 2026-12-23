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

import { app, safeStorage } from "electron";
import { writeSync } from "fs";
import { createInterface } from "readline";
import type { KeyringAnswer, KeyringRequest } from "./keyring";
import { sendNoReports } from "./no-reports";

/** After the three every process has; Chromium may write to those. */
const ANSWERS = 3;

function answer({ call, text }: KeyringRequest) {
  if (call === "isAvailable") return safeStorage.isEncryptionAvailable();
  if (call === "encrypt")
    return safeStorage.encryptString(text).toString("base64");
  return safeStorage.decryptString(Buffer.from(text, "base64"));
}

/** Each line is a request. It ends with the app, or when the app closes the pipe. */
sendNoReports();
app.disableHardwareAcceleration();
app.whenReady().then(() => {
  const requests = createInterface({ input: process.stdin });
  requests.on("line", (line) => {
    const request: KeyringRequest = JSON.parse(line);
    const reply: KeyringAnswer = { id: request.id };
    try {
      reply.result = answer(request);
    } catch (e) {
      reply.error = (e as Error).message;
    }
    try {
      writeSync(ANSWERS, `${JSON.stringify(reply)}\n`);
    } catch {
      app.exit(); // the app is gone
    }
  });
  requests.on("close", () => app.exit());
});

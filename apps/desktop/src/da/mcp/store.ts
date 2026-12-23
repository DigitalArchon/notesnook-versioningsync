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

import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { app } from "electron";
import { existsSync, readFileSync, renameSync, writeFileSync } from "fs";
import path from "path";

/** An AI tool the user added. Its key is kept only as a hash. */
export type MCPTool = {
  id: string;
  name: string;
  client: string;
  /** The access profile it uses (kept by the window, with the rules). */
  profile: string;
  addedAt: number;
};
/** An app that saves notes with their pictures, not an AI tool (see core's app-tools). */
export const isApp = ({ client }: MCPTool) =>
  client === "da-assistant" || client === "da-toolkit";
type StoredTool = MCPTool & { keyHash: string };

export type MCPSettings = {
  isOn: boolean;
  isHttpOn: boolean;
  httpPort: number;
  tools: StoredTool[];
};

const DEFAULTS: MCPSettings = {
  isOn: false,
  isHttpOn: false,
  httpPort: 27483,
  tools: []
};

/** <data folder>/da-mcp.json: this computer's own, never synced or backed up. */
const file = () => path.join(app.getPath("userData"), "da-mcp.json");
let settings: MCPSettings | undefined;

export function mcpSettings(): MCPSettings {
  if (settings) return settings;
  try {
    settings = existsSync(file())
      ? { ...DEFAULTS, ...JSON.parse(readFileSync(file(), "utf8")) }
      : { ...DEFAULTS };
  } catch (e) {
    console.error("da-mcp.json can't be read:", e);
    settings = { ...DEFAULTS };
  }
  return settings as MCPSettings;
}

export function changeMCPSettings(change: Partial<MCPSettings>) {
  settings = { ...mcpSettings(), ...change };
  const part = `${file()}.part`;
  writeFileSync(part, JSON.stringify(settings, null, 2), { mode: 0o600 });
  renameSync(part, file());
}

const hash = (key: string) => createHash("sha256").update(key).digest();

/** Adds a tool, and gives its key: the only time it can be seen. */
export function addTool(tool: Omit<MCPTool, "id" | "addedAt">) {
  const key = `nnda_${randomBytes(32).toString("base64url")}`;
  const added: StoredTool = {
    ...tool,
    id: randomBytes(8).toString("hex"),
    addedAt: Date.now(),
    keyHash: hash(key).toString("hex")
  };
  changeMCPSettings({ tools: [...mcpSettings().tools, added] });
  return { id: added.id, key };
}

export function toolWithKey(key: string | undefined): MCPTool | undefined {
  if (!key) return;
  const given = hash(key);
  return mcpSettings().tools.find((tool) =>
    timingSafeEqual(Buffer.from(tool.keyHash, "hex"), given)
  );
}

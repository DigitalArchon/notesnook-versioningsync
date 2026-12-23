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

export type Setup = {
  /** Said above what is copied: where it goes. */
  how: string;
  copy: { label?: string; text: string }[];
  note?: string;
};
type Access = { name: string; command: string; url: string; key: string };

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "notesnook";
const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;
const KEY = "NOTESNOOK_MCP_TOKEN";

const entry = ({ command, key }: Access) => ({
  command,
  args: [],
  env: { [KEY]: key }
});
const mcpServers = (access: Access) =>
  JSON.stringify({ mcpServers: { notesnook: entry(access) } }, null, 2);

const app = (name: string) => ({
  name,
  isApp: true,
  setup: ({ key }: Access): Setup => ({
    how: `In ${name}'s settings, choose Notesnook and paste this key:`,
    copy: [{ text: key }],
    note: `If its settings have no such page, ${name} needs an update first.`
  })
});

/**
 * How each AI tool is told of the app, from its own docs (looked up
 * 2026-12-22). They change: "Other" has everything a tool could need.
 */
export const CLIENTS: Record<
  string,
  {
    name: string;
    /** In the list of tools, where the name alone doesn't say enough. */
    title?: string;
    isHttp?: boolean;
    /** Gets what an app needs, not an AI: see core's app-tools. */
    isApp?: boolean;
    setup: (access: Access) => Setup;
  }
> = {
  "da-assistant": app("DA Assistant"),
  "da-toolkit": app("DA Toolkit"),
  "claude-code": {
    name: "Claude Code",
    setup: ({ command, key }) => ({
      how: "Run this in a terminal:",
      copy: [
        {
          text: `claude mcp add --scope user --env ${KEY}=${key} --transport stdio notesnook -- ${quote(
            command
          )}`
        }
      ]
    })
  },
  "claude-desktop": {
    name: "Claude Desktop",
    setup: (access) => ({
      how: "Add this to ~/.config/Claude/claude_desktop_config.json, then quit Claude Desktop and start it again:",
      copy: [{ text: mcpServers(access) }]
    })
  },
  "cherry-studio": {
    name: "Cherry Studio",
    setup: (access) => ({
      how: "In Settings, MCP Servers, Add, choose Import from JSON, and paste this:",
      copy: [{ text: mcpServers(access) }]
    })
  },
  // over HTTP: Jan from Flathub is shut off from this computer's programs
  jan: {
    name: "Jan",
    isHttp: true,
    setup: ({ url, key }) => ({
      how: "In Jan's Settings, MCP Servers, choose Add MCP Server, press the {···} button at the top right of that window, paste this and save. A green dot beside Notesnook in the list means Jan is connected:",
      copy: [
        {
          text: JSON.stringify(
            {
              notesnook: {
                type: "http",
                url,
                headers: { Authorization: `Bearer ${key}` }
              }
            },
            null,
            2
          )
        }
      ],
      note: "Two more things in Jan's settings. On the same page, set Tool call timeout to 90 seconds: with Jan's own 30, it tells the AI a change has failed while you are still reading what it asks for. And if the AI says it can't see your notes, open the page of the model's provider, press the pencil beside the model, turn on Tools and save. Jan doesn't do that by itself for a provider you added."
    })
  },
  "lm-studio": {
    name: "LM Studio",
    setup: (access) => ({
      how: "In the Program tab, choose Install, then Edit mcp.json, and add this:",
      copy: [{ text: mcpServers(access) }]
    })
  },
  lumo: {
    name: "Lumo",
    title: "Lumo Desktop",
    setup: ({ command, key }) => ({
      how: "In Lumo's settings, Connectors, press Add MCP server…, fill in these and press Add server. Leave its other fields empty:",
      copy: [
        { label: "ID", text: "notesnook" },
        { label: "Display name", text: "Notesnook" },
        { label: "Command", text: command },
        { label: "Secret environment", text: `${KEY}=${key}` }
      ],
      note: "Lumo asks you before it uses a connector you added yourself. Allow it there within a minute. For a change to a note, Notesnook then asks as well, and shows you what would change."
    })
  },
  "open-webui": {
    name: "Open WebUI",
    isHttp: true,
    setup: ({ url, key }) => ({
      how: "In the admin settings, Integrations, add an external tool server of the type MCP (Streamable HTTP), with Bearer as its auth:",
      copy: [
        { label: "URL", text: url },
        { label: "Key", text: key }
      ],
      note: "Open WebUI has to run on this computer. In Docker, it only reaches this address with host networking (--network=host). The key is Open WebUI's: everyone you let use this connection there gets your notes."
    })
  },
  vscode: {
    name: "VS Code",
    title: "VS Code or VSCodium",
    setup: ({ command, key }) => ({
      how: "Run the command MCP: Open User Configuration, and add this:",
      copy: [
        {
          text: JSON.stringify(
            {
              servers: {
                notesnook: { type: "stdio", command, env: { [KEY]: key } }
              }
            },
            null,
            2
          )
        }
      ],
      note: "In VSCodium, this command is there only once Chat: Disable AI Features is unticked in the settings, and the chat needs an extension that provides a model. An AI extension with a chat of its own, such as Claude Code, doesn't use this list: add it here as a tool of its own."
    })
  },
  cursor: {
    name: "Cursor",
    setup: (access) => ({
      how: "Add this to ~/.cursor/mcp.json:",
      copy: [{ text: mcpServers(access) }]
    })
  },
  other: {
    name: "Another tool",
    setup: (access) => ({
      how: "Most tools take this (stdio), or its command and environment variable on their own:",
      copy: [
        { text: mcpServers(access) },
        { label: "Over HTTP: the URL", text: access.url },
        {
          label: "Over HTTP: the header",
          text: `Authorization: Bearer ${access.key}`
        }
      ],
      note: 'A tool installed as a Flatpak or Snap usually needs HTTP. That address only answers with "Also over HTTP" on.'
    })
  }
};

/** A name a new tool is given: its client's, with a number if that is taken. */
export function freeName(client: string, taken: string[]) {
  const { name } = CLIENTS[client];
  const used = new Set(taken.map(slug));
  let free = name;
  for (let i = 2; used.has(slug(free)); i++) free = `${name} ${i}`;
  return free;
}

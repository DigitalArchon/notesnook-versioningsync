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

import { AccessLevel, AccessProfile } from "@notesnook/core";
import {
  Button,
  Checkbox,
  Flex,
  Input,
  Label,
  Text
} from "@theme-ui/components";
import { ReactNode } from "react";
import { Trash } from "../../components/icons";
import { ConfirmDialog } from "../../dialogs/confirm";
import { Setting, SettingsGroup } from "../../dialogs/settings/types";
import { showToast } from "../../utils/toast";
import { setDAFeature, useDAFeatures } from "../features";
import {
  AITool,
  acceptWaiting,
  addProfile,
  changeAIAccess,
  changeProfile,
  changeToolProfile,
  refuseWaiting,
  removeProfile,
  removeTool,
  useAIAccess
} from "./access";
import { AddAIToolDialog } from "./add-tool-dialog";
import { Choice } from "./choice";
import { AILogDialog } from "./log-dialog";
import { LEVEL_NAMES } from "./menu";

const isOff = () => !useAIAccess.getState().isOn;
const onStateChange: Setting["onStateChange"] = (listener) => {
  const stop = [
    useAIAccess.subscribe(listener),
    useDAFeatures.subscribe(listener)
  ];
  return () => stop.forEach((unsubscribe) => unsubscribe());
};
const change = (settings: Parameters<typeof changeAIAccess>[0]) =>
  changeAIAccess(settings).catch((e) => showToast("error", e.message));

const syncSwitch = (
  key: "syncAIAccess" | "widenWithoutAsking",
  title: string,
  description: string,
  isHidden: () => boolean
): Setting => ({
  key: `da-${key}`,
  title,
  description,
  onStateChange,
  isHidden: () => isOff() || isHidden(),
  components: [
    {
      type: "toggle",
      isToggled: () => useDAFeatures.getState()[key],
      toggle: () => setDAFeature(key, !useDAFeatures.getState()[key])
    }
  ]
});

export const AIToolsSettings: SettingsGroup = {
  key: "da-ai-tools",
  section: "da-config",
  header: "AI tools",
  isHidden: () => !IS_DESKTOP_APP,
  settings: [
    {
      key: "da-mcp",
      keywords: ["ai", "mcp", "da config", "claude", "lm studio", "jan"],
      title: "Local access for AI tools (MCP)",
      description: () => {
        const { error } = useAIAccess.getState();
        return (
          "Lets AI tools on this computer (Claude Code, Jan, LM Studio, " +
          "Cherry Studio and others) work with the notes you choose, and no " +
          "others. Nothing in Notesnook DA itself uses AI. Locked notes are " +
          "never given. A note a tool reads goes wherever that tool sends " +
          "it, which can be its provider's servers." +
          (error ? `\n${error}` : "")
        );
      },
      onStateChange,
      components: [
        {
          type: "toggle",
          isToggled: () => useAIAccess.getState().isOn,
          toggle: () => change({ isOn: !useAIAccess.getState().isOn })
        }
      ]
    },
    {
      key: "da-mcp-waiting",
      title: "Another computer of yours gives AI tools more access",
      description: () => {
        const { access, profiles } = useAIAccess.getState();
        const waiting = Object.values(access.pending);
        const names = new Set(
          waiting.map(
            ({ key }) =>
              profiles.find((p) => p.id === key.split("/")[1])?.name || "?"
          )
        );
        return `${waiting.length} ${
          waiting.length === 1 ? "change" : "changes"
        } to ${[...names].join(
          ", "
        )}. Not used on this computer until you accept.`;
      },
      onStateChange,
      isHidden: () =>
        isOff() || !Object.keys(useAIAccess.getState().access.pending).length,
      components: [
        {
          type: "button",
          title: "Accept",
          variant: "secondary",
          action: acceptWaiting
        },
        {
          type: "button",
          title: "Refuse",
          variant: "secondary",
          action: refuseWaiting
        }
      ]
    },
    {
      key: "da-mcp-tools",
      title: "Your AI tools",
      description: "Each has a key of its own, and uses one access profile.",
      onStateChange,
      isHidden: isOff,
      components: [
        {
          type: "button",
          title: "Add an AI tool…",
          variant: "secondary",
          action: () => void AddAIToolDialog.show({})
        },
        { type: "custom", component: Tools }
      ]
    },
    {
      key: "da-mcp-profiles",
      title: "Access profiles",
      description:
        "What the tools using a profile may do. Set it for single notes, " +
        "notebooks, tags and colours by right-clicking them and choosing AI " +
        "access. A note's own setting counts first, then the strictest of its " +
        "notebooks, tags and colour, then what the profile says here.",
      onStateChange,
      isHidden: isOff,
      components: [
        {
          type: "button",
          title: "Add a profile",
          variant: "secondary",
          action: () => addProfile("New profile")
        },
        { type: "custom", component: Profiles }
      ]
    },
    {
      key: "da-mcp-http",
      title: "Also over HTTP",
      description: () =>
        `For tools that can't start a program, such as Jan and Open WebUI. At http://127.0.0.1:${
          useAIAccess.getState().httpPort
        }/mcp, on this computer only: other computers and web pages can't use it.`,
      onStateChange,
      isHidden: isOff,
      components: [
        {
          type: "toggle",
          isToggled: () => useAIAccess.getState().isHttpOn,
          toggle: () => change({ isHttpOn: !useAIAccess.getState().isHttpOn })
        }
      ]
    },
    {
      key: "da-mcp-port",
      title: "Port",
      description: "Tools you have already set up need the new address.",
      onStateChange,
      isHidden: () => isOff() || !useAIAccess.getState().isHttpOn,
      components: [
        {
          type: "input",
          inputType: "number",
          min: 1024,
          max: 65535,
          defaultValue: () => useAIAccess.getState().httpPort,
          onChange: (httpPort) => {
            if (httpPort >= 1024 && httpPort <= 65535) change({ httpPort });
          }
        }
      ]
    },
    {
      key: "da-mcp-log",
      title: "What AI tools did",
      description: "Which tool used which notes, and when.",
      onStateChange,
      isHidden: isOff,
      components: [
        {
          type: "button",
          title: "Show",
          variant: "secondary",
          action: () => void AILogDialog.show({})
        }
      ]
    },
    syncSwitch(
      "syncAIAccess",
      "Sync access profiles between your computers",
      "Goes the same way as version history, encrypted too. Tools and their " +
        "keys stay on each computer. A change that gives less access is used " +
        "at once; one that gives more waits until you accept it here.",
      () => !useDAFeatures.getState().syncHistory
    ),
    syncSwitch(
      "widenWithoutAsking",
      "Use changes that give more access without asking",
      "Then a computer of yours that is stolen while signed in could open " +
        "your notes to the AI tools on this one.",
      () =>
        !useDAFeatures.getState().syncHistory ||
        !useDAFeatures.getState().syncAIAccess
    )
  ]
};

function Row({ children, ...rest }: { children: ReactNode }) {
  return (
    <Flex
      {...rest}
      sx={{
        alignItems: "center",
        flexWrap: "wrap",
        gap: 2,
        py: 2,
        borderBottom: "1px solid",
        borderColor: "separator"
      }}
    >
      {children}
    </Flex>
  );
}

function Tools() {
  const { tools, profiles } = useAIAccess();
  if (!tools.length) return null;
  return (
    <Flex sx={{ flexDirection: "column", width: "100%" }}>
      {tools.map((tool) => (
        <Row key={tool.id} data-test-id="ai-tool">
          <Text variant="body" sx={{ flex: 1, minWidth: 120 }}>
            {tool.name}
          </Text>
          <Choice
            id="ai-tool-profile"
            title="Access profile"
            value={tool.profile}
            options={[
              ...profiles.map(({ id, name }) => ({ value: id, title: name })),
              ...(profiles.some((p) => p.id === tool.profile)
                ? []
                : [{ value: tool.profile, title: "No profile: no access" }])
            ]}
            onChange={(profile) => changeToolProfile(tool.id, profile)}
          />
          <Button
            variant="icon"
            title="Remove"
            data-test-id="ai-tool-remove"
            onClick={() => askToRemove(tool)}
          >
            <Trash size={16} color="icon-error" />
          </Button>
        </Row>
      ))}
    </Flex>
  );
}

async function askToRemove({ id, name }: AITool) {
  const isSure = await ConfirmDialog.show({
    title: `Remove ${name}?`,
    message: "Its key stops working at once.",
    positiveButtonText: "Remove",
    negativeButtonText: "Cancel"
  });
  if (isSure) await removeTool(id);
}

function Profiles() {
  const { profiles, tools } = useAIAccess();
  return (
    <Flex sx={{ flexDirection: "column", width: "100%" }}>
      {profiles.map((profile) => (
        <Profile
          key={profile.id}
          profile={profile}
          usedBy={tools.filter((tool) => tool.profile === profile.id)}
        />
      ))}
    </Flex>
  );
}

type ProfileProps = { profile: AccessProfile; usedBy: AITool[] };
function Profile({ profile, usedBy }: ProfileProps) {
  const { id, name, everything, askFirst, rules } = profile;
  const levels = Object.values(rules);
  const count = (level: AccessLevel) =>
    levels.filter((other) => other === level).length;
  return (
    <Row data-test-id="ai-profile">
      <Input
        key={name} // so that it follows a new name from another computer
        defaultValue={name}
        maxLength={60}
        title="The profile's name"
        sx={{ flex: 1, minWidth: 120 }}
        onBlur={(e) => {
          const next = e.target.value.trim();
          if (next && next !== name) changeProfile(id, { name: next });
          else e.target.value = name;
        }}
      />
      <Choice
        id="ai-profile-everything"
        title="For everything without a setting of its own"
        value={everything}
        options={(Object.keys(LEVEL_NAMES) as AccessLevel[]).map((level) => ({
          value: level,
          title: `Everything else: ${LEVEL_NAMES[level].toLowerCase()}`
        }))}
        onChange={(level) =>
          changeProfile(id, { everything: level as AccessLevel })
        }
      />
      <Label
        variant="text.body"
        sx={{ width: "auto", alignItems: "center", flexShrink: 0 }}
      >
        <Checkbox
          checked={askFirst}
          onChange={(e) =>
            changeProfile(id, { askFirst: e.currentTarget.checked })
          }
        />
        Ask me before each change
      </Label>
      <Button
        variant="icon"
        data-test-id="ai-profile-remove"
        disabled={usedBy.length > 0}
        title={
          usedBy.length
            ? `Used by ${usedBy.map((tool) => tool.name).join(", ")}`
            : "Remove"
        }
        onClick={() => removeProfile(id)}
      >
        <Trash size={16} color="icon-error" />
      </Button>
      <Text variant="subBody" sx={{ width: "100%" }}>
        Set by you: {count("read")} to read, {count("write")} to read and
        change, {count("none")} with no access
      </Text>
    </Row>
  );
}

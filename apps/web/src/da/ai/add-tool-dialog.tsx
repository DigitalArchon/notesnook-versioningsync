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

import { Button, Flex, Label, Text } from "@theme-ui/components";
import { ReactNode, useState } from "react";
import { BaseDialogProps, DialogManager } from "../../common/dialog-manager";
import Dialog from "../../components/dialog";
import Field from "../../components/field";
import { writeToClipboard } from "../../utils/clipboard";
import { showToast } from "../../utils/toast";
import { addTool, changeAIAccess, useAIAccess } from "./access";
import { Choice } from "./choice";
import { CLIENTS, Setup, freeName } from "./clients";

export const AddAIToolDialog = DialogManager.register(function AddAIToolDialog({
  onClose
}: BaseDialogProps<boolean>) {
  const { tools, profiles, command, httpPort } = useAIAccess();
  const taken = tools.map((tool) => tool.name);
  const [client, setClient] = useState("claude-code");
  const [name, setName] = useState(() => freeName(client, taken));
  const [profile, setProfile] = useState(profiles[0]?.id || "");
  const [setup, setSetup] = useState<Setup>();

  if (setup)
    return (
      <Dialog
        testId="ai-tool-setup-dialog"
        isOpen={true}
        width={560}
        title={`Set up ${name}`}
        description="The key is shown only now. If it gets lost, remove the tool and add it again."
        onClose={() => onClose(true)}
        positiveButton={{ text: "Done", onClick: () => onClose(true) }}
      >
        <Flex sx={{ flexDirection: "column", gap: 2, pb: 1 }}>
          <Text variant="body">{setup.how}</Text>
          {setup.copy.map((item) => (
            <Copyable key={item.text} {...item} />
          ))}
          {setup.note && <Text variant="subBody">{setup.note}</Text>}
          <Text variant="subBody">
            It can reach only what its access profile lets it: right now{" "}
            {isEmpty(profiles.find((p) => p.id === profile))
              ? "nothing. Right-click a note, notebook, tag or colour and choose AI access."
              : "what you have set."}
          </Text>
        </Flex>
      </Dialog>
    );

  return (
    <Dialog
      testId="add-ai-tool-dialog"
      isOpen={true}
      width={480}
      title="Add an AI tool"
      description="A note a tool reads goes wherever that tool sends it: to its provider, or nowhere if its model runs on this computer."
      onClose={() => onClose(false)}
      negativeButton={{ text: "Cancel", onClick: () => onClose(false) }}
      positiveButton={{
        text: "Add",
        disabled: !name.trim() || !profile,
        onClick: async () => {
          const { isHttp, setup } = CLIENTS[client];
          try {
            const key = await addTool(name.trim(), client, profile);
            if (isHttp) await changeAIAccess({ isHttpOn: true });
            const url = `http://127.0.0.1:${httpPort}/mcp`;
            setSetup(setup({ name, command, url, key }));
          } catch (e) {
            showToast("error", (e as Error).message);
          }
        }
      }}
    >
      <Flex sx={{ flexDirection: "column", gap: 2 }}>
        <Labelled label="The tool">
          <Choice
            id="ai-tool-client"
            value={client}
            options={Object.entries(CLIENTS).map(
              ([value, { name, title }]) => ({
                value,
                title: title || name
              })
            )}
            onChange={(client) => {
              setClient(client);
              setName(freeName(client, taken));
            }}
          />
        </Labelled>
        <Field
          id="ai-tool-name"
          label="Its name here"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
        <Labelled label="Access profile">
          <Choice
            id="ai-tool-profile"
            value={profile}
            options={profiles.map(({ id, name }) => ({
              value: id,
              title: name
            }))}
            onChange={setProfile}
          />
        </Labelled>
        {CLIENTS[client].isHttp && (
          <Text variant="subBody">
            This turns on access over HTTP, on this computer only.
          </Text>
        )}
      </Flex>
    </Dialog>
  );
});

const isEmpty = (profile?: { everything: string; rules: object }) =>
  !profile ||
  (profile.everything === "none" &&
    Object.values(profile.rules).every((level) => level === "none"));

function Labelled(props: { label: string; children: ReactNode }) {
  return (
    <Label variant="text.body" sx={{ flexDirection: "column", gap: 1 }}>
      {props.label}
      {props.children}
    </Label>
  );
}

function Copyable({ label, text }: { label?: string; text: string }) {
  return (
    <Flex sx={{ flexDirection: "column", gap: 1 }}>
      {label && <Text variant="subBody">{label}</Text>}
      <Flex sx={{ gap: 1, alignItems: "start" }}>
        <Text
          as="pre"
          data-test-id="ai-tool-setup-text"
          variant="body"
          sx={{
            flex: 1,
            m: 0,
            p: 2,
            fontFamily: "monospace",
            fontSize: "subBody",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            userSelect: "text",
            bg: "var(--background-secondary)",
            borderRadius: "default"
          }}
        >
          {text}
        </Text>
        <Button
          variant="secondary"
          onClick={async () => {
            await writeToClipboard({ "text/plain": text });
            showToast("success", "Copied");
          }}
        >
          Copy
        </Button>
      </Flex>
    </Flex>
  );
}

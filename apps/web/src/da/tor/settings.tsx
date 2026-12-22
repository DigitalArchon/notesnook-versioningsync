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

import { getFormattedDate } from "@notesnook/common";
import { Button, Flex, Text } from "@theme-ui/components";
import { desktop } from "../../common/desktop-bridge";
import { Trash } from "../../components/icons";
import { ConfirmDialog } from "../../dialogs/confirm";
import { Setting } from "../../dialogs/settings/types";
import { useDAFeatures } from "../features";
import {
  Through,
  setThrough,
  syncHistoryNow,
  useHistorySync
} from "../history-sync";
import { EnterCodeDialog, ShowCodeDialog } from "./pairing-dialogs";
import { OtherComputer, describeTor, usePeers } from "./peers";

const isOff = () => !useDAFeatures.getState().syncHistory;
export const isThroughTor = () => useHistorySync.getState().through === "tor";

const onStateChange: Setting["onStateChange"] = (listener) => {
  const stop = [
    usePeers.subscribe(listener),
    useHistorySync.subscribe(listener),
    useDAFeatures.subscribe(listener)
  ];
  return () => stop.forEach((unsubscribe) => unsubscribe());
};

export const TorSettings: Setting[] = [
  {
    key: "da-history-through",
    keywords: ["tor"],
    title: "How it gets to your other computers",
    description:
      "Through a folder works even when they are never on together. Through " +
      "Tor needs no folder and no cloud: your computers connect to each " +
      "other directly, whenever two are on. Your network can tell that you " +
      "use Tor, but not what for.",
    onStateChange,
    isHidden: isOff,
    components: [
      {
        type: "dropdown",
        options: [
          { value: "folder", title: "Through a folder" },
          { value: "tor", title: "Directly, through Tor" }
        ],
        selectedOption: () => useHistorySync.getState().through,
        onSelectionChanged: (value) => setThrough(value as Through)
      }
    ]
  },
  {
    key: "da-tor-computers",
    title: "Your other computers",
    description: () =>
      [describeTor(usePeers.getState()), useHistorySync.getState().error]
        .filter(Boolean)
        .join("\n"),
    onStateChange,
    isHidden: () => isOff() || !isThroughTor(),
    components: () => [
      ...(usePeers.getState().computers.length
        ? [
            {
              type: "button" as const,
              title: "Sync now",
              variant: "secondary" as const,
              action: async () => {
                await syncHistoryNow();
                await desktop?.da.tor.syncNow.mutate();
              }
            }
          ]
        : []),
      {
        type: "button",
        title: "Show a code…",
        variant: "secondary",
        action: () => void ShowCodeDialog.show({})
      },
      {
        type: "button",
        title: "Enter a code…",
        variant: "secondary",
        action: () => void EnterCodeDialog.show({})
      },
      { type: "custom", component: Computers }
    ]
  }
];

function Computers() {
  const computers = usePeers((state) => state.computers);
  return (
    <Flex sx={{ flexDirection: "column", width: "100%" }}>
      {computers.map((computer) => (
        <Flex
          key={computer.id}
          data-test-id="tor-computer"
          sx={{
            alignItems: "center",
            gap: 2,
            py: 2,
            borderBottom: "1px solid",
            borderColor: "separator"
          }}
        >
          <Flex sx={{ flex: 1, flexDirection: "column" }}>
            <Text variant="body">{computer.name}</Text>
            <Text variant="subBody">{describe(computer)}</Text>
          </Flex>
          <Button
            variant="icon"
            title="Remove"
            onClick={() => askToRemove(computer)}
          >
            <Trash size={16} color="icon-error" />
          </Button>
        </Flex>
      ))}
    </Flex>
  );
}

function describe({ isSyncing, lastSync, error }: OtherComputer) {
  if (isSyncing) return "Syncing…";
  const last = lastSync
    ? `Last synced ${getFormattedDate(lastSync)}.`
    : "Not synced yet.";
  return error ? `${last} ${error}` : last;
}

async function askToRemove({ id, name }: OtherComputer) {
  const isSure = await ConfirmDialog.show({
    title: `Remove ${name}?`,
    message:
      "Your computers stop syncing version history with it. What it has already stays on it.",
    positiveButtonText: "Remove",
    negativeButtonText: "Cancel"
  });
  if (isSure) await desktop?.da.tor.remove.mutate({ id });
}
